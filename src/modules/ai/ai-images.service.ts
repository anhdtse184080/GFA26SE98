import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BadRequestError,
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from '../../common/errors/index.js';
import {
  AI_IMAGE_EDITOR,
  type AiImageEditor,
} from '../../common/ports/ai-image-editor.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import {
  IMAGE_PREVIEW_RENDERER,
  type ImagePreviewRenderer,
} from '../../common/ports/image-preview-renderer.js';
import { detectImageType } from '../../common/upload/image-type.js';
import type { UploadedFileData } from '../../common/upload/single-file-upload.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import type { DesignStyle } from '../design-styles/entities/design-style.entity.js';
import { DesignStylesService } from '../design-styles/design-styles.service.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import { AiConversationsRepository } from './ai-conversations.repository.js';
import { AiGenerationsRepository } from './ai-generations.repository.js';
import type { AiQuota, AiStreamEvent } from './ai.service.js';
import type { AiConversation } from './entities/ai-conversation.entity.js';
import type { AiGeneration } from './entities/ai-generation.entity.js';
import type {
  AiMessage,
  AiMessageAttachment,
} from './entities/ai-message.entity.js';
import {
  PROMPT_TEMPLATE_CODES,
  type PromptTemplate,
} from './entities/prompt-template.entity.js';
import { PromptTemplatesRepository } from './prompt-templates.repository.js';

const MB = 1024 * 1024;
/** Ảnh phòng khách gửi: PNG / JPEG / WebP ≤ 20 MB. */
export const MAX_AI_IMAGE_BYTES = 20 * MB;
/** Cạnh dài tối đa của ảnh sau chuẩn hóa (lưu và gửi provider). */
const NORMALIZED_MAX_EDGE = 2048;
const ALLOWED_AI_IMAGES = '.png, .jpg, .jpeg, .webp';
/** Độ dài tối đa của mô tả phong cách đưa vào prompt ảnh (ký tự). */
const STYLE_BRIEF_MAX_CHARS = 1500;

/** Vẽ lại theo phong cách (ảnh gốc / đổi phong cách) hoặc sửa tiếp ảnh AI đã vẽ, giữ phong cách. */
type RestyleMode = 'RESTYLE' | 'REFINE';

export function invalidAiImage(): BusinessRuleError {
  return new BusinessRuleError(
    'INVALID_AI_IMAGE',
    'Ảnh không đúng định dạng hoặc vượt dung lượng cho phép',
    { allowed: ALLOWED_AI_IMAGES, maxBytes: MAX_AI_IMAGE_BYTES },
  );
}

export interface RestyleRequest {
  /** Yêu cầu của khách (có thể rỗng khi chỉ gửi ảnh). */
  content: string;
  file: UploadedFileData | null;
  baseImageId: string | null;
  styleId: string | null;
}

export interface AiAttachmentFile {
  data: Buffer;
  contentType: string;
  fileName: string;
}

interface BaseImage {
  data: Buffer;
  mimeType: string;
  /** Ảnh có sẵn trong hội thoại (sửa tiếp); `null` = ảnh khách vừa upload. */
  existing: AiMessageAttachment | null;
}

interface RestyleContext {
  actor: AuthUser;
  project: Project;
  conversation: AiConversation;
  template: PromptTemplate;
  style: DesignStyle;
  mode: RestyleMode;
  question: string;
  base: BaseImage;
  baseAttachment: AiMessageAttachment;
  userMessage: AiMessage;
  generation: AiGeneration;
  quota: AiQuota;
  signal: AbortSignal;
}

/**
 * Chat AI của khách – vẽ lại ảnh phòng theo phong cách (v23, DB_CONTEXT §0 v23): khách gửi ảnh phòng (hoặc chọn một ảnh
 * đã có trong hội thoại để sửa tiếp), provider AI giữ kiến trúc, thay nội thất / vật liệu / màu theo phong cách. Mỗi
 * lần = 1 `ai_generations` (`DESIGN_VARIATION`) + 1 lượt AI. Không gọi provider / FileStorage trong transaction: lưu ảnh
 * gốc → `uow.run` giữ lượt + tin USER + generation PENDING → provider → lưu ảnh kết quả → `uow.run` ghi SUCCESS + tin
 * ASSISTANT. Lỗi provider → FAILED, trả lượt. Client ngắt trong lúc vẽ → FAILED `CLIENT_ABORTED`, vẫn tính lượt; ảnh
 * đã vẽ xong thì vẫn lưu tin ASSISTANT (khách thấy khi tải lại hội thoại). Tách khỏi `AiService` vì service đó đã vượt ~600 dòng.
 */
@Injectable()
export class AiImagesService {
  private readonly logger = new Logger(AiImagesService.name);
  private readonly inputUsdPerMtok: Decimal;
  private readonly outputUsdPerMtok: Decimal;

  constructor(
    private readonly conversations: AiConversationsRepository,
    private readonly generations: AiGenerationsRepository,
    private readonly templates: PromptTemplatesRepository,
    private readonly projects: ProjectsService,
    private readonly styles: DesignStylesService,
    private readonly uow: UnitOfWork,
    @Inject(AI_IMAGE_EDITOR) private readonly editor: AiImageEditor,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(IMAGE_PREVIEW_RENDERER)
    private readonly images: ImagePreviewRenderer,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.inputUsdPerMtok = new Decimal(
      config.get('OPENAI_IMAGE_INPUT_USD_PER_MTOK', { infer: true }),
    );
    this.outputUsdPerMtok = new Decimal(
      config.get('OPENAI_IMAGE_OUTPUT_USD_PER_MTOK', { infer: true }),
    );
  }

  /**
   * Gọi từ `AiService.startReply` sau khi đã kiểm hội thoại của actor, quyền xem dự án, dự án chưa hủy. Lỗi ném ở đây
   * (trước khi stream) thành JSON thường.
   * @throws ForbiddenError `AI_IMAGE_EDIT_FORBIDDEN` (không phải Customer)
   * @throws BadRequestError `INVALID_AI_IMAGE_REQUEST` | `INVALID_BASE_IMAGE`
   * @throws BusinessRuleError `INVALID_AI_IMAGE` | `AI_STYLE_REQUIRED` | `DESIGN_STYLE_INACTIVE` | `AI_QUOTA_EXCEEDED`
   * @throws NotFoundError `DESIGN_STYLE_NOT_FOUND`
   * @throws ServiceUnavailableError `AI_PROVIDER_NOT_CONFIGURED` | `AI_PROMPT_NOT_CONFIGURED`
   */
  async startRestyle(
    actor: AuthUser,
    project: Project,
    conversation: AiConversation,
    request: RestyleRequest,
    signal: AbortSignal,
  ): Promise<AsyncIterable<AiStreamEvent>> {
    if (actor.role !== 'CUSTOMER') {
      throw new ForbiddenError(
        'AI_IMAGE_EDIT_FORBIDDEN',
        'Chỉ khách hàng dùng được tính năng vẽ lại ảnh phòng theo phong cách',
      );
    }
    if (request.file && request.baseImageId) {
      throw new BadRequestError(
        'INVALID_AI_IMAGE_REQUEST',
        'Chỉ gửi một trong hai: ảnh mới (file) hoặc ảnh có sẵn (baseImageId)',
      );
    }
    if (!this.editor.isConfigured()) {
      throw new ServiceUnavailableError(
        'AI_PROVIDER_NOT_CONFIGURED',
        'Chưa cấu hình dịch vụ AI (OPENAI_API_KEY)',
      );
    }
    const question = request.content.trim();
    const base = request.file
      ? await this.readUploadedImage(request.file)
      : await this.readExistingImage(conversation, request.baseImageId ?? '');
    const style = await this.resolveStyle(request.styleId, base, project);
    const mode: RestyleMode =
      base.existing?.source === 'AI' &&
      base.existing.styleId === style.id &&
      question
        ? 'REFINE'
        : 'RESTYLE';
    const template = await this.getTemplateOrThrow(mode);
    this.projects.assertAiQuotaAvailable(project);

    // Ảnh mới: lưu bản đã chuẩn hóa (không còn EXIF / GPS) trước transaction; transaction lỗi thì xóa.
    const baseAttachment =
      base.existing ?? (await this.storeImage(conversation, base, 'UPLOAD'));
    const { userMessage, generation, quota } = await this.uow
      .run(async () => {
        const reserved = await this.projects.reserveAiGeneration(project);
        const message = await this.conversations.createMessage({
          conversationId: conversation.id,
          role: 'USER',
          content: question,
          attachments: [baseAttachment],
          generationId: null,
        });
        const created = await this.generations.create({
          projectId: project.id,
          designVersionId: null,
          requestedBy: actor.id,
          promptTemplateId: template.id,
          type: 'DESIGN_VARIATION',
          input: {
            text: question,
            imageUrls: [baseAttachment.url],
            requirementIds: [],
            conversationId: conversation.id,
          },
          modelProvider: this.editor.provider,
          modelName: this.editor.modelName,
          modelParams: {
            mode,
            styleId: style.id,
            baseAttachmentId: baseAttachment.id,
            ...this.editor.params,
          },
        });
        conversation.touch(
          question || `Phòng theo phong cách ${style.name}`,
          this.clock.now(),
        );
        await this.conversations.save(conversation);
        return { userMessage: message, generation: created, quota: reserved };
      })
      .catch(async (error: unknown) => {
        if (!base.existing) await this.deleteQuietly(baseAttachment.url);
        throw error;
      });

    return this.streamRestyle({
      actor,
      project,
      conversation,
      template,
      style,
      mode,
      question,
      base,
      baseAttachment,
      userMessage,
      generation,
      quota,
      signal,
    });
  }

  /**
   * Tải ảnh đính kèm của tin AI (ảnh khách gửi / ảnh AI vẽ). Chỉ người tạo hội thoại.
   * @throws NotFoundError `AI_ATTACHMENT_NOT_FOUND`
   */
  async downloadAttachment(
    messageId: string,
    attachmentId: string,
    actor: AuthUser,
  ): Promise<AiAttachmentFile> {
    const notFound = () =>
      new NotFoundError(
        'AI_ATTACHMENT_NOT_FOUND',
        'Không tìm thấy ảnh đính kèm',
        { messageId, attachmentId },
      );
    const message = await this.conversations.findMessageById(messageId);
    if (!message) throw notFound();
    const conversation = await this.conversations.findById(
      message.conversationId,
    );
    if (!conversation || conversation.createdBy !== actor.id) throw notFound();
    await this.projects.getAccessibleProject(conversation.projectId, actor);
    const attachment = message.attachments?.find((a) => a.id === attachmentId);
    if (!attachment) throw notFound();
    const data = await this.storage.read(attachment.url);
    if (!data) throw notFound();
    return {
      data,
      contentType: attachment.mimeType,
      fileName: `${attachment.source === 'AI' ? 'ai' : 'room'}-${attachment.id}.jpg`,
    };
  }

  // ---------- Stream ----------

  private async *streamRestyle(
    ctx: RestyleContext,
  ): AsyncGenerator<AiStreamEvent> {
    yield { event: 'message', data: ctx.userMessage };
    let usage = { inputTokens: 0, outputTokens: 0 };
    let resultKey: string | null = null;
    try {
      yield { event: 'status', data: { kind: 'GENERATING_IMAGE' } };
      const prompt = ctx.template.render({
        styleName: ctx.style.name,
        styleDescription: styleBrief(ctx.style),
        customerRequest: ctx.question || '(khách không ghi thêm yêu cầu)',
      });
      const result = await this.editor.edit({
        image: ctx.base.data,
        mimeType: ctx.base.mimeType,
        prompt,
        safetyIdentifier: createHash('sha256')
          .update(ctx.actor.id)
          .digest('hex'),
        signal: ctx.signal,
      });
      usage = {
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
      };
      // Ảnh đã vẽ xong (đã tốn phí): lưu kể cả khi client vừa ngắt.
      const attachment = await this.storeImage(
        ctx.conversation,
        { data: result.image, mimeType: result.mimeType, existing: null },
        'AI',
        { styleId: ctx.style.id, baseAttachmentId: ctx.baseAttachment.id },
      );
      resultKey = attachment.url;
      const caption = this.caption(ctx);
      const assistant = await this.uow.run(async () => {
        ctx.generation.succeed(
          {
            text: caption,
            images: [{ url: attachment.url }],
            structured: {
              mode: ctx.mode,
              styleId: ctx.style.id,
              baseAttachmentId: ctx.baseAttachment.id,
              attachmentId: attachment.id,
            },
          },
          { ...usage, cost: this.costOf(usage) },
          this.clock.now(),
        );
        await this.generations.save(ctx.generation);
        const message = await this.conversations.createMessage({
          conversationId: ctx.conversation.id,
          role: 'ASSISTANT',
          content: caption,
          attachments: [attachment],
          generationId: ctx.generation.id,
        });
        ctx.conversation.touch(ctx.question, this.clock.now());
        await this.conversations.save(ctx.conversation);
        return message;
      });
      assistant.generation = ctx.generation;
      yield { event: 'delta', data: { text: caption } };
      yield {
        event: 'done',
        data: {
          message: assistant,
          generationId: ctx.generation.id,
          usage,
          quota: ctx.quota,
        },
      };
    } catch (error) {
      if (resultKey) await this.deleteQuietly(resultKey);
      const aborted = !resultKey && (ctx.signal.aborted || isAbortError(error));
      if (!aborted) {
        this.logger.error(
          `Lượt vẽ ảnh AI ${ctx.generation.id} lỗi: ${errorMessage(error)}`,
        );
      }
      await this.failGeneration(ctx, aborted, error, usage);
      if (!aborted) {
        yield {
          event: 'error',
          data: {
            code: 'AI_PROVIDER_ERROR',
            message:
              'AI chưa vẽ được ảnh này (ảnh không phù hợp hoặc dịch vụ đang lỗi), lượt này không bị tính. Vui lòng thử ảnh khác hoặc thử lại sau',
          },
        };
      }
    }
  }

  /** Client ngắt → vẫn tính lượt; lỗi provider / lưu kết quả → trả lượt. Không lưu tin ASSISTANT. */
  private async failGeneration(
    ctx: RestyleContext,
    aborted: boolean,
    error: unknown,
    usage: { inputTokens: number; outputTokens: number },
  ): Promise<void> {
    try {
      await this.uow.run(async () => {
        ctx.generation.fail(
          aborted ? 'CLIENT_ABORTED' : errorMessage(error),
          { ...usage, cost: this.costOf(usage) },
          this.clock.now(),
        );
        await this.generations.save(ctx.generation);
        if (!aborted) await this.projects.releaseAiGeneration(ctx.project.id);
      });
    } catch (saveError) {
      this.logger.error(
        `Không ghi được lỗi của lượt vẽ ảnh AI ${ctx.generation.id}: ${errorMessage(saveError)}`,
      );
    }
  }

  // ---------- Private ----------

  /** Kiểm định dạng theo nội dung, chuẩn hóa (xoay, thu nhỏ, bỏ metadata) sang JPEG. @throws BusinessRuleError `INVALID_AI_IMAGE` */
  private async readUploadedImage(file: UploadedFileData): Promise<BaseImage> {
    if (file.size > MAX_AI_IMAGE_BYTES || !detectImageType(file.buffer)) {
      throw invalidAiImage();
    }
    let data: Buffer;
    try {
      data = await this.images.normalizeImage(file.buffer, {
        maxEdge: NORMALIZED_MAX_EDGE,
      });
    } catch {
      throw invalidAiImage();
    }
    return { data, mimeType: 'image/jpeg', existing: null };
  }

  /** Ảnh có sẵn trong chính hội thoại này. @throws BadRequestError `INVALID_BASE_IMAGE` */
  private async readExistingImage(
    conversation: AiConversation,
    attachmentId: string,
  ): Promise<BaseImage> {
    const invalid = () =>
      new BadRequestError(
        'INVALID_BASE_IMAGE',
        'Ảnh được chọn không có trong hội thoại này',
        { baseImageId: attachmentId },
      );
    const message = await this.conversations.findMessageWithAttachment(
      conversation.id,
      attachmentId,
    );
    const attachment = message?.attachments?.find((a) => a.id === attachmentId);
    if (!attachment) throw invalid();
    const data = await this.storage.read(attachment.url);
    if (!data) throw invalid();
    return { data, mimeType: attachment.mimeType, existing: attachment };
  }

  /**
   * `styleId` khách chọn → phong cách của ảnh AI đang sửa tiếp → phong cách ưa thích của dự án.
   * @throws BusinessRuleError `AI_STYLE_REQUIRED` | `DESIGN_STYLE_INACTIVE`
   * @throws NotFoundError `DESIGN_STYLE_NOT_FOUND`
   */
  private async resolveStyle(
    styleId: string | null,
    base: BaseImage,
    project: Project,
  ): Promise<DesignStyle> {
    const id = styleId ?? base.existing?.styleId ?? project.preferredStyleId;
    if (!id) {
      throw new BusinessRuleError(
        'AI_STYLE_REQUIRED',
        'Chọn phong cách thiết kế để AI vẽ lại ảnh phòng',
      );
    }
    const style = await this.styles.get(id);
    if (!style.isActive) {
      throw new BusinessRuleError(
        'DESIGN_STYLE_INACTIVE',
        'Phong cách thiết kế này đã ngừng sử dụng',
        { styleId: id },
      );
    }
    return style;
  }

  /** @throws ServiceUnavailableError `AI_PROMPT_NOT_CONFIGURED` */
  private async getTemplateOrThrow(mode: RestyleMode): Promise<PromptTemplate> {
    const code =
      mode === 'RESTYLE'
        ? PROMPT_TEMPLATE_CODES.ROOM_IMAGE_RESTYLE
        : PROMPT_TEMPLATE_CODES.ROOM_IMAGE_REFINE;
    const template = await this.templates.findActiveByCode(code);
    if (!template) {
      throw new ServiceUnavailableError(
        'AI_PROMPT_NOT_CONFIGURED',
        'Chưa có prompt vẽ lại ảnh phòng (chạy npm run seed)',
        { code },
      );
    }
    return template;
  }

  private async storeImage(
    conversation: AiConversation,
    image: BaseImage,
    source: AiMessageAttachment['source'],
    meta: { styleId: string | null; baseAttachmentId: string | null } = {
      styleId: null,
      baseAttachmentId: null,
    },
  ): Promise<AiMessageAttachment> {
    const id = randomUUID();
    const key = `ai-conversations/${conversation.id}/${id}.jpg`;
    await this.storage.save(key, image.data, image.mimeType);
    return {
      id,
      url: key,
      mimeType: image.mimeType,
      sizeBytes: image.data.length,
      source,
      styleId: meta.styleId,
      baseAttachmentId: meta.baseAttachmentId,
    };
  }

  private async deleteQuietly(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(`Không xóa được file ${key}: ${errorMessage(error)}`);
    }
  }

  private caption(ctx: RestyleContext): string {
    if (ctx.mode === 'REFINE') {
      return `Mình đã chỉnh ảnh theo yêu cầu của bạn, vẫn giữ phong cách **${ctx.style.name}**. Bạn có thể chọn ảnh này để sửa tiếp.`;
    }
    return (
      `Đây là phòng của bạn theo phong cách **${ctx.style.name}**: giữ tường, cửa và góc chụp, thay đồ nội thất, ` +
      'vật liệu và màu sắc. Ảnh chỉ để tham khảo ý tưởng, Designer sẽ lên phương án chi tiết. ' +
      'Bạn có thể chọn ảnh này và nhắn yêu cầu để AI sửa tiếp.'
    );
  }

  private costOf(usage: { inputTokens: number; outputTokens: number }): string {
    return this.inputUsdPerMtok
      .mul(usage.inputTokens)
      .plus(this.outputUsdPerMtok.mul(usage.outputTokens))
      .div(1_000_000)
      .toFixed(6);
  }
}

/** Mô tả phong cách (tư liệu RAG, có thể dài) gọn lại cho prompt ảnh. */
function styleBrief(style: DesignStyle): string {
  const text = style.description?.replace(/\s+/g, ' ').trim();
  if (!text) return `Phong cách ${style.name}`;
  return text.length > STYLE_BRIEF_MAX_CHARS
    ? `${text.slice(0, STYLE_BRIEF_MAX_CHARS)}…`
    : text;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
