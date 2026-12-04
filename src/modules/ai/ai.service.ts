import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { ROLE_DISPLAY_NAMES } from '../../common/auth/role-code.js';
import {
  BadRequestError,
  BusinessRuleError,
  NotFoundError,
  ServiceUnavailableError,
} from '../../common/errors/index.js';
import { formatVnd } from '../../common/mail-templates/mail-layout.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import {
  AI_CHAT_MODEL,
  type AiChatInputItem,
  type AiChatModel,
  type AiToolDefinition,
} from '../../common/ports/ai-chat-model.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ROOM_TYPES } from '../apartments/entities/room.entity.js';
import type { Project } from '../projects/entities/project.entity.js';
import {
  type ProjectAiBrief,
  ProjectsService,
} from '../projects/projects.service.js';
import {
  SiteSurveysService,
  type SurveyNotes,
} from '../site-surveys/site-surveys.service.js';
import { AiConversationsRepository } from './ai-conversations.repository.js';
import { AiGenerationsRepository } from './ai-generations.repository.js';
import { AiImagesService, type RestyleRequest } from './ai-images.service.js';
import { AiKnowledgeService } from './ai-knowledge.service.js';
import type { AiConversation } from './entities/ai-conversation.entity.js';
import type {
  AiGeneration,
  AiSuggestedProduct,
} from './entities/ai-generation.entity.js';
import type { AiMessage } from './entities/ai-message.entity.js';
import {
  COLOR_FAMILIES,
  MATERIAL_FAMILIES,
  SIZE_CLASSES,
} from './entities/knowledge-chunk.entity.js';
import {
  PROMPT_TEMPLATE_CODES,
  type PromptTemplate,
} from './entities/prompt-template.entity.js';
import { PromptTemplatesRepository } from './prompt-templates.repository.js';

/** Số đoạn tư liệu phong cách đưa vào prompt (Customer) / trả cho tool. */
const STYLE_CONTEXT_CHUNKS = 4;
const DEFAULT_PRODUCT_RESULTS = 6;
const MAX_PRODUCT_RESULTS = 8;
const PRODUCT_CARD_LIMIT = 24;

/** Tư vấn phong cách (Customer) / gợi ý sản phẩm (Designer, Staff, Admin). */
type AdvisorMode = 'STYLE' | 'PRODUCT';

/** Sự kiện gửi về client qua SSE, theo thứ tự. `done` hoặc `error` là sự kiện cuối. */
export type AiStreamEvent =
  | { event: 'message'; data: AiMessage }
  | {
      event: 'status';
      data: {
        kind: 'SEARCHING_STYLES' | 'SEARCHING_PRODUCTS' | 'GENERATING_IMAGE';
      };
    }
  | { event: 'delta'; data: { text: string } }
  | { event: 'products'; data: { items: AiSuggestedProduct[] } }
  | {
      event: 'done';
      data: {
        message: AiMessage;
        generationId: string;
        usage: { inputTokens: number; outputTokens: number };
        quota: AiQuota;
      };
    }
  | { event: 'error'; data: { code: string; message: string } };

export interface AiQuota {
  limit: number;
  used: number;
}

export interface AiConversationPage extends Paginated<AiConversation> {
  quota: AiQuota;
}

interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** Ngữ cảnh một câu trả lời đã giữ lượt (sau transaction mở đầu). */
interface ReplyContext {
  actor: AuthUser;
  mode: AdvisorMode;
  project: Project;
  conversation: AiConversation;
  template: PromptTemplate;
  history: AiMessage[];
  question: string;
  userMessage: AiMessage;
  generation: AiGeneration;
  quota: AiQuota;
  signal: AbortSignal;
}

interface ToolCallResult {
  output: string;
  products: AiSuggestedProduct[];
}

/**
 * Chat AI theo dự án (DB_CONTEXT §4.7, §6 quy tắc 11, v20): hội thoại riêng của người tạo; mỗi câu trả lời = 1
 * `ai_generations` + 1 lượt `ai_generation_used` (gộp mọi vòng tool). Câu trả lời stream từ OpenAI về client (SSE).
 * - Customer: tư vấn phong cách (RAG trên `STYLE_GUIDE`, không có tool sản phẩm).
 * - Designer / Staff / Admin: gợi ý sản phẩm thật (tool `search_products`: lọc theo nhóm thuộc tính → BM25 + vector, giá đọc từ `products`).
 * Không gọi OpenAI trong transaction: giữ lượt + ghi tin USER + generation PENDING → commit → stream → transaction
 * ghi kết quả. Lỗi provider → FAILED, trả lượt; client ngắt → FAILED `CLIENT_ABORTED`, vẫn tính lượt.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly maxHistory: number;
  private readonly maxOutputTokens: number;
  private readonly maxToolRounds: number;
  private readonly inputUsdPerMtok: Decimal;
  private readonly outputUsdPerMtok: Decimal;

  constructor(
    private readonly conversations: AiConversationsRepository,
    private readonly generations: AiGenerationsRepository,
    private readonly templates: PromptTemplatesRepository,
    private readonly knowledge: AiKnowledgeService,
    private readonly images: AiImagesService,
    private readonly projects: ProjectsService,
    private readonly siteSurveys: SiteSurveysService,
    private readonly uow: UnitOfWork,
    @Inject(AI_CHAT_MODEL) private readonly model: AiChatModel,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.maxHistory = config.get('AI_CHAT_MAX_HISTORY', { infer: true });
    this.maxOutputTokens = config.get('AI_CHAT_MAX_OUTPUT_TOKENS', {
      infer: true,
    });
    this.maxToolRounds = config.get('AI_CHAT_MAX_TOOL_ROUNDS', { infer: true });
    this.inputUsdPerMtok = new Decimal(
      config.get('OPENAI_CHAT_INPUT_USD_PER_MTOK', { infer: true }),
    );
    this.outputUsdPerMtok = new Decimal(
      config.get('OPENAI_CHAT_OUTPUT_USD_PER_MTOK', { infer: true }),
    );
  }

  // ---------- Hội thoại ----------

  /** Hội thoại của actor trong dự án (mới nhất trước) + hạn mức AI. @throws NotFoundError `PROJECT_NOT_FOUND` */
  async listConversations(
    projectId: string,
    actor: AuthUser,
    page: PageRequest,
  ): Promise<AiConversationPage> {
    const project = await this.projects.getAccessibleProject(projectId, actor);
    const result = await this.conversations.findPageByCreator(
      project.id,
      actor.id,
      page,
    );
    return { ...result, quota: quotaOf(project) };
  }

  /**
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `PROJECT_CLOSED` (dự án CANCELLED)
   */
  async createConversation(
    projectId: string,
    actor: AuthUser,
    title: string | null,
  ): Promise<AiConversation> {
    const project = await this.projects.getAccessibleProject(projectId, actor);
    this.assertChatOpen(project);
    return this.conversations.create({
      projectId: project.id,
      createdBy: actor.id,
      title: title?.trim() || null,
    });
  }

  /** @throws NotFoundError `AI_CONVERSATION_NOT_FOUND` */
  async getConversation(
    id: string,
    actor: AuthUser,
  ): Promise<{ conversation: AiConversation; quota: AiQuota }> {
    const conversation = await this.getOwnConversationOrThrow(id, actor);
    const project = await this.projects.getAccessibleProject(
      conversation.projectId,
      actor,
    );
    return { conversation, quota: quotaOf(project) };
  }

  /**
   * Tin của hội thoại, mới trước; `before` = id tin cũ nhất đang có.
   * @throws NotFoundError `AI_CONVERSATION_NOT_FOUND` | `AI_MESSAGE_NOT_FOUND`
   */
  async listMessages(
    id: string,
    actor: AuthUser,
    before: string | undefined,
    limit: number,
  ): Promise<{ items: AiMessage[]; hasMore: boolean }> {
    const conversation = await this.getOwnConversationOrThrow(id, actor);
    let cursor: AiMessage | null = null;
    if (before) {
      cursor = await this.conversations.findMessageById(before);
      if (!cursor || cursor.conversationId !== conversation.id) {
        throw new NotFoundError(
          'AI_MESSAGE_NOT_FOUND',
          'Không tìm thấy tin nhắn trong hội thoại',
          { messageId: before },
        );
      }
    }
    return this.conversations.findMessagePage(conversation.id, cursor, limit);
  }

  // ---------- Gửi câu hỏi, stream câu trả lời ----------

  /**
   * Kiểm tra, giữ lượt AI, ghi tin USER rồi trả luồng sự kiện của câu trả lời. Lỗi ném ra ở đây (trước khi stream)
   * thành response JSON thường; lỗi trong luồng thành sự kiện `error`. Có ảnh (`file` / `baseImageId`, v23) → vẽ lại
   * ảnh phòng theo phong cách (`AiImagesService`).
   * @throws NotFoundError `AI_CONVERSATION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws BadRequestError `AI_MESSAGE_EMPTY` | `INVALID_AI_IMAGE_REQUEST`
   * @throws BusinessRuleError `PROJECT_CLOSED` | `AI_QUOTA_EXCEEDED`
   * @throws ServiceUnavailableError `AI_PROVIDER_NOT_CONFIGURED` | `AI_PROMPT_NOT_CONFIGURED`
   */
  async startReply(
    id: string,
    actor: AuthUser,
    request: RestyleRequest,
    signal: AbortSignal,
  ): Promise<AsyncIterable<AiStreamEvent>> {
    const question = request.content.trim();
    const conversation = await this.getOwnConversationOrThrow(id, actor);
    const project = await this.projects.getAccessibleProject(
      conversation.projectId,
      actor,
    );
    this.assertChatOpen(project);
    if (request.file || request.baseImageId) {
      return this.images.startRestyle(
        actor,
        project,
        conversation,
        request,
        signal,
      );
    }
    if (request.styleId) {
      throw new BadRequestError(
        'INVALID_AI_IMAGE_REQUEST',
        'styleId chỉ dùng khi gửi ảnh (file hoặc baseImageId)',
      );
    }
    if (!question) {
      throw new BadRequestError(
        'AI_MESSAGE_EMPTY',
        'Nhập câu hỏi hoặc gửi ảnh phòng',
      );
    }
    if (!this.model.isConfigured()) {
      throw new ServiceUnavailableError(
        'AI_PROVIDER_NOT_CONFIGURED',
        'Chưa cấu hình dịch vụ AI (OPENAI_API_KEY)',
      );
    }
    const mode: AdvisorMode = actor.role === 'CUSTOMER' ? 'STYLE' : 'PRODUCT';
    const template = await this.getTemplateOrThrow(mode);
    const history = await this.conversations.findRecentMessages(
      conversation.id,
      this.maxHistory - 1,
    );

    const { userMessage, generation, quota } = await this.uow.run(async () => {
      const reserved = await this.projects.reserveAiGeneration(project);
      const message = await this.conversations.createMessage({
        conversationId: conversation.id,
        role: 'USER',
        content: question,
        attachments: null,
        generationId: null,
      });
      const created = await this.generations.create({
        projectId: project.id,
        designVersionId: null,
        requestedBy: actor.id,
        promptTemplateId: template.id,
        type: 'CHAT',
        input: {
          text: question,
          imageUrls: [],
          requirementIds: [],
          conversationId: conversation.id,
        },
        modelProvider: this.model.provider,
        modelName: this.model.modelName,
        modelParams: {
          mode,
          maxOutputTokens: this.maxOutputTokens,
          maxToolRounds: this.maxToolRounds,
        },
      });
      conversation.touch(question, this.clock.now());
      await this.conversations.save(conversation);
      return { userMessage: message, generation: created, quota: reserved };
    });

    return this.streamReply({
      actor,
      mode,
      project,
      conversation,
      template,
      history,
      question,
      userMessage,
      generation,
      quota,
      signal,
    });
  }

  private async *streamReply(ctx: ReplyContext): AsyncGenerator<AiStreamEvent> {
    yield { event: 'message', data: ctx.userMessage };
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };
    let text = '';
    const products = new Map<string, AiSuggestedProduct>();
    try {
      let knowledge = '';
      if (ctx.mode === 'STYLE' && this.knowledge.isConfigured()) {
        yield { event: 'status', data: { kind: 'SEARCHING_STYLES' } };
        knowledge = await this.styleContext(ctx.question);
      }
      const [brief, surveyNotes] = await Promise.all([
        this.projects.getAiBrief(ctx.project),
        this.siteSurveys.findConfirmedSurveyNotes(ctx.project.id),
      ]);
      const instructions = ctx.template.render({
        userRole: ROLE_DISPLAY_NAMES[ctx.actor.role],
        projectBrief: formatBrief(brief, surveyNotes),
        styleKnowledge: knowledge || '(không có tư liệu phù hợp)',
      });
      const tools = ctx.mode === 'PRODUCT' ? await this.productTools() : [];

      let input: AiChatInputItem[] = [
        ...ctx.history.map((m): AiChatInputItem => ({
          type: 'message',
          role: m.role === 'USER' ? 'user' : 'assistant',
          content: historyText(m),
        })),
        { type: 'message', role: 'user', content: ctx.question },
      ];
      let previousTurnId: string | null = null;
      for (let round = 0; ; round++) {
        throwIfAborted(ctx.signal);
        // Vòng cuối không cho gọi tool nữa: model phải trả lời bằng kết quả đã có.
        const allowTools = round < this.maxToolRounds;
        const calls: { callId: string; name: string; argumentsJson: string }[] =
          [];
        let turnId: string | null = null;
        for await (const chunk of this.model.streamTurn({
          instructions,
          input,
          tools: allowTools ? tools : [],
          previousTurnId,
          maxOutputTokens: this.maxOutputTokens,
          signal: ctx.signal,
        })) {
          if (chunk.type === 'text-delta') {
            text += chunk.text;
            yield { event: 'delta', data: { text: chunk.text } };
          } else if (chunk.type === 'tool-call') {
            calls.push(chunk);
          } else {
            usage.inputTokens += chunk.inputTokens;
            usage.outputTokens += chunk.outputTokens;
            turnId = chunk.turnId;
          }
        }
        if (!calls.length || !allowTools) break;

        const outputs: AiChatInputItem[] = [];
        for (const call of calls) {
          yield {
            event: 'status',
            data: {
              kind:
                call.name === 'search_products'
                  ? 'SEARCHING_PRODUCTS'
                  : 'SEARCHING_STYLES',
            },
          };
          const result = await this.executeTool(call.name, call.argumentsJson);
          if (result.products.length) {
            for (const p of result.products) {
              if (products.size < PRODUCT_CARD_LIMIT) products.set(p.id, p);
            }
            yield { event: 'products', data: { items: result.products } };
          }
          outputs.push({
            type: 'tool-result',
            callId: call.callId,
            output: result.output,
          });
        }
        input = outputs;
        previousTurnId = turnId;
      }

      const finalText =
        text.trim() ||
        'Xin lỗi, mình chưa trả lời được câu này. Bạn thử hỏi cụ thể hơn nhé.';
      const assistant = await this.uow.run(async () => {
        ctx.generation.succeed(
          {
            text: finalText,
            images: [],
            structured: { products: [...products.values()] },
          },
          { ...usage, cost: this.costOf(usage) },
          this.clock.now(),
        );
        await this.generations.save(ctx.generation);
        const message = await this.conversations.createMessage({
          conversationId: ctx.conversation.id,
          role: 'ASSISTANT',
          content: finalText,
          attachments: null,
          generationId: ctx.generation.id,
        });
        ctx.conversation.touch(ctx.question, this.clock.now());
        await this.conversations.save(ctx.conversation);
        return message;
      });
      assistant.generation = ctx.generation;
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
      const aborted = ctx.signal.aborted || isAbortError(error);
      if (!aborted) {
        this.logger.error(
          `Lượt AI ${ctx.generation.id} lỗi: ${errorMessage(error)}`,
        );
      }
      await this.failGeneration(ctx, aborted, error, usage);
      if (!aborted) {
        yield {
          event: 'error',
          data: {
            code: 'AI_PROVIDER_ERROR',
            message:
              'Trợ lý AI đang gặp lỗi, câu hỏi này không bị tính lượt. Vui lòng thử lại sau',
          },
        };
      }
    }
  }

  /** Client ngắt → vẫn tính lượt (token đã tốn); lỗi provider → trả lượt. Không lưu tin ASSISTANT. */
  private async failGeneration(
    ctx: ReplyContext,
    aborted: boolean,
    error: unknown,
    usage: Usage,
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
        `Không ghi được lỗi của lượt AI ${ctx.generation.id}: ${errorMessage(saveError)}`,
      );
    }
  }

  // ---------- Tool ----------

  private async productTools(): Promise<AiToolDefinition[]> {
    const [categories, styles] = await Promise.all([
      this.knowledge.listCategoryCodes(),
      this.knowledge.listStyleCodes(),
    ]);
    // Từ điển thuộc tính chưa nạp được → chunk không có nhóm thuộc tính, không cho lọc theo nhóm.
    const attributes = this.knowledge.attributeOptions();
    const productAttributeParams = attributes
      ? {
          colorFamily: attributeParam('Nhóm màu', attributes.colors),
          materialFamily: attributeParam(
            'Nhóm chất liệu',
            attributes.materials,
          ),
          roomType: attributeParam('Phòng sử dụng', attributes.rooms),
          sizeClass: attributeParam('Cỡ so với cùng loại', attributes.sizes),
        }
      : {};
    const styleAttributeParams = attributes
      ? {
          colorFamily: attributeParam('Nhóm màu', attributes.colors),
          materialFamily: attributeParam(
            'Nhóm chất liệu',
            attributes.materials,
          ),
        }
      : {};
    return [
      {
        name: 'search_products',
        description:
          'Tìm sản phẩm thật trong catalog của nhà cung cấp đối tác (chỉ sản phẩm đang bán) theo mô tả, có thể lọc ' +
          'theo danh mục, phong cách, khoảng giá, nhóm màu, nhóm chất liệu, phòng, cỡ, thương hiệu. Bộ lọc loại hẳn ' +
          'sản phẩm không khớp: chỉ điền khi người dùng nêu rõ yêu cầu; câu phủ định ("không thích màu đỏ") thì không ' +
          'lọc mà mô tả trong query. Trả danh sách sản phẩm kèm giá (VND). Danh mục: ' +
          categories.map((c) => `${c.code} = ${c.name}`).join(', ') +
          '. Phong cách: ' +
          styles.map((s) => `${s.code} = ${s.name}`).join(', ') +
          '.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                'Mô tả sản phẩm cần tìm bằng tiếng Việt (loại đồ, chất liệu, màu, kiểu dáng, công năng)',
            },
            categoryCode: {
              type: 'string',
              enum: categories.map((c) => c.code),
              description: 'Mã danh mục (tùy chọn)',
            },
            styleCode: {
              type: 'string',
              enum: styles.map((s) => s.code),
              description: 'Mã phong cách (tùy chọn)',
            },
            minPrice: { type: 'number', description: 'Giá thấp nhất, VND' },
            maxPrice: { type: 'number', description: 'Giá cao nhất, VND' },
            ...productAttributeParams,
            brand: {
              type: 'string',
              description:
                'Tên thương hiệu (chỉ điền khi người dùng nêu tên thương hiệu)',
            },
            limit: {
              type: 'integer',
              minimum: 1,
              maximum: MAX_PRODUCT_RESULTS,
              description: `Số sản phẩm tối đa (mặc định ${DEFAULT_PRODUCT_RESULTS})`,
            },
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
      {
        name: 'search_style_guides',
        description:
          'Tra cứu đặc điểm phong cách thiết kế (bảng màu, vật liệu, đồ nội thất tiêu biểu) trong tư liệu của công ty; ' +
          'có thể lọc phong cách có dùng một nhóm màu / chất liệu.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Câu hỏi về phong cách' },
            ...styleAttributeParams,
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
    ];
  }

  /** Chạy tool model gọi; tham số sai → trả lỗi cho model (không ném) để model tự sửa. */
  private async executeTool(
    name: string,
    argumentsJson: string,
  ): Promise<ToolCallResult> {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(argumentsJson) as Record<string, unknown>;
    } catch {
      return toolError('Tham số không phải JSON hợp lệ');
    }
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) return toolError('Thiếu "query"');

    const colorFamily = optionalEnum(args.colorFamily, COLOR_FAMILIES);
    const materialFamily = optionalEnum(args.materialFamily, MATERIAL_FAMILIES);
    if (name === 'search_style_guides') {
      const chunks = await this.knowledge.searchStyleGuides(
        query,
        STYLE_CONTEXT_CHUNKS,
        { colorFamily, materialFamily },
      );
      return {
        output: JSON.stringify({ styleGuides: chunks }),
        products: [],
      };
    }
    if (name !== 'search_products') {
      return toolError(`Không có công cụ "${name}"`);
    }
    const limit = clampInt(
      args.limit,
      1,
      MAX_PRODUCT_RESULTS,
      DEFAULT_PRODUCT_RESULTS,
    );
    const found = await this.knowledge.searchProducts(
      query,
      {
        categoryCode: optionalString(args.categoryCode),
        styleCode: optionalString(args.styleCode),
        minPrice: optionalMoney(args.minPrice),
        maxPrice: optionalMoney(args.maxPrice),
        colorFamily,
        materialFamily,
        roomType: optionalEnum(args.roomType, ROOM_TYPES),
        sizeClass: optionalEnum(args.sizeClass, SIZE_CLASSES),
        brand: optionalString(args.brand),
      },
      limit,
    );
    return {
      output: JSON.stringify({
        products: found.map((f) => f.details),
        note: found.length
          ? 'Giá là giá hiện tại trong catalog (VND).'
          : 'Không có sản phẩm phù hợp; thử nới bộ lọc hoặc mô tả khác.',
      }),
      products: found.map((f) => f.card),
    };
  }

  // ---------- Private ----------

  private async styleContext(question: string): Promise<string> {
    const chunks = await this.knowledge.searchStyleGuides(
      question,
      STYLE_CONTEXT_CHUNKS,
    );
    return chunks.map((c, i) => `[${i + 1}] ${c}`).join('\n\n');
  }

  private costOf(usage: Usage): string {
    return this.inputUsdPerMtok
      .mul(usage.inputTokens)
      .plus(this.outputUsdPerMtok.mul(usage.outputTokens))
      .div(1_000_000)
      .toFixed(6);
  }

  /** @throws ServiceUnavailableError `AI_PROMPT_NOT_CONFIGURED` */
  private async getTemplateOrThrow(mode: AdvisorMode): Promise<PromptTemplate> {
    const code =
      mode === 'STYLE'
        ? PROMPT_TEMPLATE_CODES.CHAT_STYLE_ADVISOR
        : PROMPT_TEMPLATE_CODES.CHAT_PRODUCT_ADVISOR;
    const template = await this.templates.findActiveByCode(code);
    if (!template) {
      throw new ServiceUnavailableError(
        'AI_PROMPT_NOT_CONFIGURED',
        'Chưa có prompt cho trợ lý AI (chạy npm run seed)',
        { code },
      );
    }
    return template;
  }

  /** Chỉ người tạo xem được hội thoại; người khác → 404. @throws NotFoundError `AI_CONVERSATION_NOT_FOUND` */
  private async getOwnConversationOrThrow(
    id: string,
    actor: AuthUser,
  ): Promise<AiConversation> {
    const conversation = await this.conversations.findById(id);
    if (!conversation || conversation.createdBy !== actor.id) {
      throw new NotFoundError(
        'AI_CONVERSATION_NOT_FOUND',
        'Không tìm thấy hội thoại AI',
        { conversationId: id },
      );
    }
    return conversation;
  }

  /** @throws BusinessRuleError `PROJECT_CLOSED` */
  private assertChatOpen(project: Project): void {
    if (project.status === 'CANCELLED') {
      throw new BusinessRuleError(
        'PROJECT_CLOSED',
        'Dự án đã hủy, không dùng được trợ lý AI',
        { status: project.status },
      );
    }
  }
}

function quotaOf(project: Project): AiQuota {
  return {
    limit: project.aiGenerationLimit,
    used: project.aiGenerationUsed,
  };
}

/** Độ dài tối đa của một ghi chú khảo sát đưa vào prompt (ký tự). */
const SURVEY_NOTE_MAX_CHARS = 500;

/** Bối cảnh dự án dạng văn bản cho prompt (kèm ghi chú khảo sát của Lead nếu đã xác nhận); dùng cả cho gợi ý combo. */
export function formatBrief(
  brief: ProjectAiBrief,
  surveyNotes: SurveyNotes | null,
): string {
  const lines = [
    `- Dự án: ${brief.title} (mã ${brief.code}), trạng thái ${brief.status}`,
    brief.description ? `- Mô tả / yêu cầu: ${brief.description}` : null,
    brief.householdSize ? `- Số người ở: ${brief.householdSize}` : null,
    `- Ngân sách: ${formatVnd(brief.budgetMin)} – ${formatVnd(brief.budgetMax)} (dung sai ${brief.budgetTolerancePercent}%)`,
    `- Phong cách khách ưa thích: ${brief.preferredStyle ? `${brief.preferredStyle.name} (${brief.preferredStyle.code})` : 'chưa chọn'}`,
  ];
  const apt = brief.apartment;
  if (apt) {
    lines.push(
      `- Nhà: ${apt.propertyType === 'HOUSE' ? 'nhà nhiều tầng' : 'căn hộ chung cư'} ${apt.buildingName}, ` +
        `diện tích ${apt.netArea} m²` +
        (apt.bedroomCount !== null ? `, ${apt.bedroomCount} phòng ngủ` : '') +
        (apt.bathroomCount !== null ? `, ${apt.bathroomCount} WC` : ''),
    );
    if (apt.rooms.length) {
      lines.push(
        `- Phòng: ${apt.rooms
          .map(
            (r) =>
              `${r.name} (${r.roomType}${r.area ? `, ${r.area} m²` : ''}` +
              `${r.purpose ? `, công năng: ${clip(r.purpose)}` : ''})`,
          )
          .join('; ')}`,
      );
    }
  } else {
    lines.push('- Nhà: chưa khảo sát hiện trạng');
  }
  if (surveyNotes) {
    const notes = [
      surveyNotes.leadNote ? `chung: ${clip(surveyNotes.leadNote)}` : null,
      ...surveyNotes.floors.map((f) =>
        f.note ? `${f.name}: ${clip(f.note)}` : null,
      ),
    ].filter((n): n is string => n !== null);
    if (notes.length) {
      lines.push(`- Ghi chú khảo sát hiện trạng: ${notes.join('; ')}`);
    }
  }
  return lines.filter((l): l is string => l !== null).join('\n');
}

/** Gọn một ghi chú về một dòng, cắt bớt khi quá dài. */
function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > SURVEY_NOTE_MAX_CHARS
    ? `${oneLine.slice(0, SURVEY_NOTE_MAX_CHARS)}…`
    : oneLine;
}

/** Nội dung tin gửi lại cho model chat: ảnh (v23) không gửi, chỉ ghi chú là có ảnh. */
function historyText(message: AiMessage): string {
  if (!message.attachments?.length || message.role !== 'USER') {
    return message.content;
  }
  const note = '[Khách gửi ảnh phòng để AI vẽ lại theo phong cách]';
  return message.content ? `${message.content}\n${note}` : note;
}

function toolError(message: string): ToolCallResult {
  return { output: JSON.stringify({ error: message }), products: [] };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Giá trị thuộc danh sách cho phép; khác → bỏ qua bộ lọc. */
function optionalEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | undefined {
  return typeof value === 'string' && allowed.includes(value as T)
    ? (value as T)
    : undefined;
}

/** Mô tả tham số lọc thuộc tính: danh sách mã = nhãn. */
function attributeParam(
  title: string,
  options: readonly { code: string; label: string }[],
): Record<string, unknown> {
  return {
    type: 'string',
    enum: options.map((o) => o.code),
    description: `${title} (chỉ điền khi người dùng nêu rõ): ${options.map((o) => `${o.code} = ${o.label}`).join(', ')}`,
  };
}

/** Số VND không âm → chuỗi NUMERIC; khác → bỏ qua bộ lọc. */
function optionalMoney(value: unknown): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return new Decimal(value).toFixed(2);
}

function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const error = new Error('Request aborted');
    error.name = 'AbortError';
    throw error;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
