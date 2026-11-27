import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OnEvent } from '@nestjs/event-emitter';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BadRequestError,
  BusinessRuleError,
  NotFoundError,
  ServiceUnavailableError,
} from '../../common/errors/index.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import {
  AI_CHAT_MODEL,
  type AiChatModel,
} from '../../common/ports/ai-chat-model.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { DesignsService } from '../designs/designs.service.js';
import {
  DesignVersion,
  type DesignVersionType,
} from '../designs/entities/design-version.entity.js';
import {
  RECOMMENDATIONS_REFERENCED_EVENT,
  type RecommendationsReferencedEvent,
} from '../designs/entities/product-selection.entity.js';
import type { Product } from '../products/entities/product.entity.js';
import { ProductsService } from '../products/products.service.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import { SiteSurveysService } from '../site-surveys/site-surveys.service.js';
import {
  AiComboBuilderService,
  LLM_MAX_OUTPUT_TOKENS,
  type RecommendInput,
} from './ai-combo-builder.service.js';
import { AiGenerationsRepository } from './ai-generations.repository.js';
import { AiKnowledgeService } from './ai-knowledge.service.js';
import { AiRecommendationsRepository } from './ai-recommendations.repository.js';
import type { AiQuota } from './ai.service.js';
import {
  type AssembledCombo,
  AiRecommendation,
  type ComboFeatures,
  type ComboSlot,
  type RecommendationCandidate,
  type RecommendationConstraints,
} from './entities/ai-recommendation.entity.js';
import {
  PROMPT_TEMPLATE_CODES,
  type PromptTemplate,
} from './entities/prompt-template.entity.js';
import { PromptTemplatesRepository } from './prompt-templates.repository.js';

const RENDER: DesignVersionType = 'RENDER_3D';
/** Số slot (nhóm món cùng phòng, danh mục, block) tối đa mỗi lần gợi ý. */
const MAX_SLOTS = 20;
/** Gợi ý kèm sản phẩm còn chọn được (giá hiện tại đọc từ `products`). */
export interface RecommendationView {
  recommendation: AiRecommendation;
  /** id → sản phẩm còn chọn được; không có = ngừng bán / supplier hết hợp tác. */
  products: Map<string, Product>;
}

export interface CreatedRecommendation extends RecommendationView {
  quota: AiQuota;
}

export interface AcceptedRecommendation extends RecommendationView {
  /** Lựa chọn để áp vào editor rồi lưu bằng `POST /design-versions/:id/edits` (kèm `recommendationId`). */
  selections: { elementId: string; productId: string }[];
  unavailableProductIds: string[];
}

/**
 * AI gợi ý combo sản phẩm cho Designer (DB_CONTEXT §4.7, v22; chỉ `PRODUCT_COMBO`) trên bản RENDER_3D hiện tại:
 * 1. Phạm vi: một phòng hoặc vài món (FURNITURE / DECOR / LIGHTING có danh mục), gộp món cùng phòng + danh mục + block.
 * 2. Ngân sách phần gợi ý: chia ngân sách dự án còn lại (trừ phí thiết kế, món đã chọn ngoài phạm vi) theo giá trung
 *    vị danh mục của mọi món còn trống, hoặc Designer nhập.
 * 3. Ứng viên mỗi slot: RAG lai (`AiKnowledgeService`) lọc theo danh mục, bỏ hàng không vừa kích thước, bù từ catalog.
 * 4. Ghép 3 phương án bằng code (`AiRecommendation.assembleCombos`), LLM chỉ xếp hạng + viết lý do (không thêm sản
 *    phẩm). 1 lượt AI (`ai_generations` `PRODUCT_RECOMMENDATION`) giữ ngay trước khi gọi LLM; LLM lỗi / output không
 *    dùng được → trả lượt, lý do theo mẫu câu. Embedding không tính lượt.
 * Áp dụng: Designer chọn phương án (`accept`) rồi lưu như chỉnh sửa thường; lựa chọn ghi `recommendation_id` được kiểm
 * qua event `design.recommendations-referenced`.
 */
@Injectable()
export class AiRecommendationsService {
  private readonly logger = new Logger(AiRecommendationsService.name);
  private readonly inputUsdPerMtok: Decimal;
  private readonly outputUsdPerMtok: Decimal;

  constructor(
    private readonly recommendations: AiRecommendationsRepository,
    private readonly generations: AiGenerationsRepository,
    private readonly templates: PromptTemplatesRepository,
    private readonly knowledge: AiKnowledgeService,
    private readonly builder: AiComboBuilderService,
    private readonly designs: DesignsService,
    private readonly projects: ProjectsService,
    private readonly contracts: ContractsService,
    private readonly products: ProductsService,
    private readonly siteSurveys: SiteSurveysService,
    private readonly uow: UnitOfWork,
    @Inject(AI_CHAT_MODEL) private readonly model: AiChatModel,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.inputUsdPerMtok = new Decimal(
      config.get('OPENAI_CHAT_INPUT_USD_PER_MTOK', { infer: true }),
    );
    this.outputUsdPerMtok = new Decimal(
      config.get('OPENAI_CHAT_OUTPUT_USD_PER_MTOK', { infer: true }),
    );
  }

  // ---------- Tạo gợi ý ----------

  /**
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws BadRequestError `INVALID_RECOMMENDATION_SCOPE`
   * @throws ForbiddenError `ROOM_NOT_ASSIGNED` | `ROOM_ASSIGNED_TO_MEMBER`
   * @throws BusinessRuleError `VERSION_NOT_EDITABLE` | `PROJECT_NOT_IN_PRODUCT_SELECTION` | `VERSION_NOT_CURRENT`
   *   | `NOTHING_TO_RECOMMEND` | `RECOMMENDATION_SCOPE_TOO_LARGE` | `NO_RECOMMENDABLE_PRODUCTS` | `AI_QUOTA_EXCEEDED`
   * @throws ServiceUnavailableError `AI_PROVIDER_NOT_CONFIGURED` | `AI_PROMPT_NOT_CONFIGURED` | `AI_PROVIDER_ERROR`
   */
  async recommend(
    versionId: string,
    actor: AuthUser,
    input: RecommendInput,
  ): Promise<CreatedRecommendation> {
    const { version, project } = await this.getWorkingVersion(versionId, actor);
    if (!this.model.isConfigured() || !this.knowledge.isConfigured()) {
      throw new ServiceUnavailableError(
        'AI_PROVIDER_NOT_CONFIGURED',
        'Chưa cấu hình dịch vụ AI (OPENAI_API_KEY)',
      );
    }
    const template = await this.getTemplateOrThrow();
    this.projects.assertAiQuotaAvailable(project);

    const elements = await this.designs.findVersionElements(version.id);
    const scope = this.builder.selectScope(elements, input);
    await this.builder.assertScopeAllowed(project, actor, scope);
    const slots = this.builder.slotsOf(scope);
    if (slots.length > MAX_SLOTS) {
      throw new BusinessRuleError(
        'RECOMMENDATION_SCOPE_TOO_LARGE',
        `Mỗi lần gợi ý tối đa ${MAX_SLOTS} nhóm món, hãy chọn ít món hơn`,
        { slots: slots.length, max: MAX_SLOTS },
      );
    }

    const [brief, surveyNotes, terms] = await Promise.all([
      this.projects.getAiBrief(project),
      this.siteSurveys.findConfirmedSurveyNotes(project.id),
      this.contracts.findTermsByProject(project.id),
    ]);
    const budget = await this.builder.allocateBudget(
      elements,
      scope,
      slots,
      brief,
      terms?.totalDesignFee ?? '0',
      input.budgetMax,
    );

    let combos: AssembledCombo[];
    let comboSlots: ComboSlot[];
    let details: Map<string, Product>;
    let anchors: ComboFeatures[];
    try {
      ({ comboSlots, details, anchors } = await this.builder.buildCandidates(
        version,
        elements,
        scope,
        slots,
        brief,
        input.note,
      ));
      combos = AiRecommendation.assembleCombos(comboSlots, anchors);
    } catch (error) {
      this.logger.error(
        `Không lấy được ứng viên gợi ý combo (version ${version.id}): ${errorMessage(error)}`,
      );
      throw new ServiceUnavailableError(
        'AI_PROVIDER_ERROR',
        'Trợ lý AI đang gặp lỗi, vui lòng thử lại sau',
      );
    }
    const unfilledElementIds = comboSlots.flatMap((s) =>
      s.options.length ? [] : s.elementIds,
    );
    if (!combos.length) {
      throw new BusinessRuleError(
        'NO_RECOMMENDABLE_PRODUCTS',
        'Không tìm được sản phẩm đang bán nào vừa với các món đã chọn',
        { unfilledElementIds },
      );
    }

    const constraints: RecommendationConstraints = {
      categoryIds: [...new Set(slots.map((s) => s.categoryId))],
      styleId: project.preferredStyleId,
      colors: [],
      budgetMin: project.budgetMin,
      budgetMax: project.budgetMax,
      tolerancePercent: project.budgetTolerancePercent,
      roomId: input.roomId,
      note: input.note,
      includeChosen: input.includeChosen,
      scopeBudget: budget.scopeBudget.toFixed(2),
      budgetSource: input.budgetMax ? 'REQUEST' : 'PROJECT',
      projectRemaining: budget.projectRemaining.toFixed(2),
      unfilledElementIds,
    };

    // Giữ 1 lượt AI ngay trước khi gọi LLM (không gọi provider trong transaction).
    const { generation, quota } = await this.uow.run(async () => {
      const reserved = await this.projects.reserveAiGeneration(project);
      const created = await this.generations.create({
        projectId: project.id,
        designVersionId: version.id,
        requestedBy: actor.id,
        promptTemplateId: template.id,
        type: 'PRODUCT_RECOMMENDATION',
        input: {
          text: input.note ?? '',
          imageUrls: [],
          requirementIds: [],
          conversationId: null,
        },
        modelProvider: this.model.provider,
        modelName: this.model.modelName,
        modelParams: {
          recommendationType: 'PRODUCT_COMBO',
          roomId: input.roomId,
          elementCount: scope.length,
          slotCount: slots.length,
          combos: combos.length,
          maxOutputTokens: LLM_MAX_OUTPUT_TOKENS,
        },
      });
      return { generation: created, quota: reserved };
    });

    const llm = await this.builder.rankWithLlm(
      template,
      combos,
      details,
      brief,
      surveyNotes,
      this.builder.scopeText(scope, brief, elements, budget, input),
    );
    const ranking = llm?.ranking ?? combos.map((_, i) => i);
    const candidates: RecommendationCandidate[] = ranking.map((i) => ({
      label: combos[i].label,
      items: combos[i].items,
      totalPrice: combos[i].totalPrice,
      score: combos[i].score,
      withinBudget: combos[i].withinBudget,
      reason:
        llm?.reasons.get(i) ??
        this.builder.fallbackReason(combos[i], budget.scopeBudget),
    }));

    const finalQuota = { ...quota };
    const saved = await this.uow.run(async () => {
      const now = this.clock.now();
      const usage = {
        inputTokens: llm?.inputTokens ?? 0,
        outputTokens: llm?.outputTokens ?? 0,
      };
      if (llm) {
        generation.succeed(
          {
            text: llm.raw,
            images: [],
            structured: {
              ranking: llm.ranking,
              reasons: [...llm.reasons].map(([index, reason]) => ({
                index,
                reason,
              })),
            },
          },
          { ...usage, cost: this.costOf(usage) },
          now,
        );
      } else {
        generation.fail(
          'LLM_UNAVAILABLE_OR_INVALID_OUTPUT',
          { ...usage, cost: this.costOf(usage) },
          now,
        );
        await this.projects.releaseAiGeneration(project.id);
        finalQuota.used = Math.max(0, finalQuota.used - 1);
      }
      await this.generations.save(generation);
      return this.recommendations.create({
        projectId: project.id,
        designVersionId: version.id,
        generationId: llm ? generation.id : null,
        type: 'PRODUCT_COMBO',
        designElementIds: scope.map((e) => e.id),
        constraints,
        candidates,
      });
    });
    return {
      recommendation: saved,
      products: await this.choosableProducts([saved]),
      quota: finalQuota,
    };
  }

  // ---------- Xem, chọn phương án ----------

  /** Gợi ý của một version, mới nhất trước. @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND` */
  async listByVersion(
    versionId: string,
    actor: AuthUser,
    page: PageRequest,
  ): Promise<Paginated<RecommendationView>> {
    const { version } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    const result = await this.recommendations.findPageByVersion(
      version.id,
      page,
    );
    const products = await this.choosableProducts(result.items);
    return {
      ...result,
      items: result.items.map((recommendation) => ({
        recommendation,
        products,
      })),
    };
  }

  /** @throws NotFoundError `AI_RECOMMENDATION_NOT_FOUND` */
  async get(id: string, actor: AuthUser): Promise<RecommendationView> {
    const recommendation = await this.getAccessibleOrThrow(id, actor);
    return {
      recommendation,
      products: await this.choosableProducts([recommendation]),
    };
  }

  /**
   * Designer chọn một phương án (ghi `accepted_candidate_index`, chọn lại được), nhận danh sách lựa chọn để áp vào
   * editor; sản phẩm đã ngừng bán bị bỏ khỏi `selections`.
   * @throws NotFoundError `AI_RECOMMENDATION_NOT_FOUND`
   * @throws BadRequestError `INVALID_CANDIDATE_INDEX`
   * @throws BusinessRuleError `PROJECT_NOT_IN_PRODUCT_SELECTION` | `VERSION_NOT_CURRENT`
   */
  async accept(
    id: string,
    actor: AuthUser,
    candidateIndex: number,
  ): Promise<AcceptedRecommendation> {
    const recommendation = await this.getAccessibleOrThrow(id, actor);
    await this.getWorkingVersion(recommendation.designVersionId, actor);
    const candidate = recommendation.accept(candidateIndex);
    await this.recommendations.save(recommendation);
    const products = await this.choosableProducts([recommendation]);
    const available = candidate.items.filter((i) => products.has(i.productId));
    return {
      recommendation,
      products,
      selections: available.flatMap((i) =>
        i.elementIds.map((elementId) => ({
          elementId,
          productId: i.productId,
        })),
      ),
      unavailableProductIds: candidate.items
        .filter((i) => !products.has(i.productId))
        .map((i) => i.productId),
    };
  }

  /**
   * Lead lưu chỉnh sửa có `recommendationId` (event trong transaction lưu): gợi ý phải thuộc bản đang sửa và có cặp
   * (món, sản phẩm) trong một phương án. Ném lỗi → rollback cả lần lưu.
   * @throws BadRequestError `INVALID_RECOMMENDATION`
   */
  @OnEvent(RECOMMENDATIONS_REFERENCED_EVENT, { suppressErrors: false })
  async validateReferences(
    event: RecommendationsReferencedEvent,
  ): Promise<void> {
    const found = await this.recommendations.findByIds([
      ...new Set(event.references.map((r) => r.recommendationId)),
    ]);
    const byId = new Map(found.map((r) => [r.id, r]));
    const invalid = event.references.filter((r) => {
      const recommendation = byId.get(r.recommendationId);
      return (
        !recommendation ||
        recommendation.designVersionId !== event.designVersionId ||
        !recommendation.proposes(r.elementId, r.productId)
      );
    });
    if (invalid.length) {
      throw new BadRequestError(
        'INVALID_RECOMMENDATION',
        'Gợi ý AI không thuộc bản đang sửa hoặc không đề xuất sản phẩm này cho món',
        { references: invalid },
      );
    }
  }

  // ---------- Phạm vi, ngân sách ----------

  /**
   * Bản RENDER_3D hiện tại của giai đoạn chọn sản phẩm mà actor (designer trong đội) xem được.
   * @throws BusinessRuleError `VERSION_NOT_EDITABLE` | `PROJECT_NOT_IN_PRODUCT_SELECTION` | `VERSION_NOT_CURRENT`
   */
  private async getWorkingVersion(
    versionId: string,
    actor: AuthUser,
  ): Promise<{ version: DesignVersion; project: Project }> {
    const accessible = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    if (accessible.version.versionType !== RENDER) {
      throw new BusinessRuleError(
        'VERSION_NOT_EDITABLE',
        'Chỉ gợi ý sản phẩm trên bản chọn sản phẩm (RENDER_3D)',
        { versionType: accessible.version.versionType },
      );
    }
    if (accessible.project.status !== 'PRODUCT_SELECTION') {
      throw new BusinessRuleError(
        'PROJECT_NOT_IN_PRODUCT_SELECTION',
        'Dự án không ở giai đoạn chọn sản phẩm',
        { status: accessible.project.status },
      );
    }
    await this.designs.assertCurrentVersion(accessible.version);
    return accessible;
  }

  // ---------- Private ----------

  /** Sản phẩm còn chọn được của mọi phương án (giá hiện tại). */
  private async choosableProducts(
    recommendations: readonly AiRecommendation[],
  ): Promise<Map<string, Product>> {
    const ids = [
      ...new Set(
        recommendations.flatMap((r) =>
          r.candidates.flatMap((c) => c.items.map((i) => i.productId)),
        ),
      ),
    ];
    if (!ids.length) return new Map();
    const found = await this.products.findChoosableWithDetails(ids);
    return new Map(found.map((p) => [p.id, p]));
  }

  /** Gợi ý mà actor xem được (theo quyền xem version / dự án). @throws NotFoundError `AI_RECOMMENDATION_NOT_FOUND` */
  private async getAccessibleOrThrow(
    id: string,
    actor: AuthUser,
  ): Promise<AiRecommendation> {
    const recommendation = await this.recommendations.findById(id);
    if (!recommendation) throw this.recommendationNotFound(id);
    try {
      await this.designs.getAccessibleDrawingVersion(
        recommendation.designVersionId,
        actor,
      );
    } catch (error) {
      if (error instanceof NotFoundError) throw this.recommendationNotFound(id);
      throw error;
    }
    return recommendation;
  }

  private recommendationNotFound(id: string): NotFoundError {
    return new NotFoundError(
      'AI_RECOMMENDATION_NOT_FOUND',
      'Không tìm thấy gợi ý AI',
      { recommendationId: id },
    );
  }

  /** @throws ServiceUnavailableError `AI_PROMPT_NOT_CONFIGURED` */
  private async getTemplateOrThrow(): Promise<PromptTemplate> {
    const code = PROMPT_TEMPLATE_CODES.PRODUCT_COMBO_RECOMMENDATION;
    const template = await this.templates.findActiveByCode(code);
    if (!template) {
      throw new ServiceUnavailableError(
        'AI_PROMPT_NOT_CONFIGURED',
        'Chưa có prompt gợi ý combo (chạy npm run seed)',
        { code },
      );
    }
    return template;
  }

  private costOf(usage: { inputTokens: number; outputTokens: number }): string {
    return this.inputUsdPerMtok
      .mul(usage.inputTokens)
      .plus(this.outputUsdPerMtok.mul(usage.outputTokens))
      .div(1_000_000)
      .toFixed(6);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
