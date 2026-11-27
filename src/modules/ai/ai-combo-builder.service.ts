import { Inject, Injectable, Logger } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BadRequestError,
  BusinessRuleError,
  ForbiddenError,
} from '../../common/errors/index.js';
import { formatVnd } from '../../common/mail-templates/mail-layout.js';
import {
  AI_CHAT_MODEL,
  type AiChatModel,
} from '../../common/ports/ai-chat-model.js';
import {
  CHOOSABLE_ELEMENT_TYPES,
  DesignElement,
} from '../designs/entities/design-element.entity.js';
import { DesignVersion } from '../designs/entities/design-version.entity.js';
import { ProductSelection } from '../designs/entities/product-selection.entity.js';
import type { Product } from '../products/entities/product.entity.js';
import { ProductsService } from '../products/products.service.js';
import type { Project } from '../projects/entities/project.entity.js';
import {
  type ProjectAiBrief,
  ProjectsService,
} from '../projects/projects.service.js';
import type { SurveyNotes } from '../site-surveys/site-surveys.service.js';
import type { AttributeOptions } from './ai-knowledge-documents.service.js';
import { AiKnowledgeService } from './ai-knowledge.service.js';
import { formatBrief } from './ai.service.js';
import type {
  AssembledCombo,
  ComboFeatures,
  ComboOption,
  ComboSlot,
  ComboVariant,
} from './entities/ai-recommendation.entity.js';
import type { PromptTemplate } from './entities/prompt-template.entity.js';
import type { ProductChunkFeatures } from './knowledge-chunks.repository.js';

/** Ứng viên lấy từ RAG mỗi slot; thiếu ứng viên vừa kích thước thì bù từ catalog (rẻ trước). */
const SEARCH_CANDIDATES = 12;
const MIN_FITTING_OPTIONS = 3;
const FALLBACK_CANDIDATES = 20;
/** Độ liên quan của ứng viên bù từ catalog (không qua RAG). */
const FALLBACK_RELEVANCE = 0.2;
export const LLM_MAX_OUTPUT_TOKENS = 800;
const LLM_TIMEOUT_MS = 45_000;
const REASON_MAX_CHARS = 300;

const VARIANT_LABELS: Readonly<Record<ComboVariant, string>> = {
  BALANCED: 'Cân bằng',
  SAVING: 'Tiết kiệm',
  PREMIUM: 'Nâng cấp',
};

/** Phạm vi Designer gửi (`POST /design-versions/:id/ai-recommendations`). */
export interface RecommendInput {
  /** Đúng một trong `roomId` / `elementIds`. */
  roomId: string | null;
  elementIds: string[];
  /** Gợi ý lại cả món đã chọn sản phẩm. */
  includeChosen: boolean;
  note: string | null;
  /** Ngân sách cho phần gợi ý (VND); null = chia từ ngân sách dự án. */
  budgetMax: string | null;
}

/** Một nhóm món giống nhau trong phạm vi gợi ý. */
export interface ScopeSlot {
  elements: DesignElement[];
  categoryId: string;
  categoryCode: string;
  categoryName: string;
  roomId: string | null;
  weight: Decimal;
  budget: Decimal;
}

export interface LlmResult {
  ranking: number[];
  reasons: Map<number, string>;
  raw: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * Dựng đầu vào cho gợi ý combo (v22; tách khỏi `AiRecommendationsService` vì cả hai vượt ~600 dòng): phạm vi (món,
 * quyền theo phòng), ngân sách phần gợi ý, ứng viên mỗi slot (RAG lai + kích thước + bù từ catalog, nhóm màu / chất
 * liệu / embedding để chấm hài hòa), một lời gọi LLM xếp hạng + viết lý do và lý do theo mẫu khi không có LLM.
 * Không ghi DB.
 */
@Injectable()
export class AiComboBuilderService {
  private readonly logger = new Logger(AiComboBuilderService.name);

  constructor(
    private readonly knowledge: AiKnowledgeService,
    private readonly projects: ProjectsService,
    private readonly products: ProductsService,
    @Inject(AI_CHAT_MODEL) private readonly model: AiChatModel,
  ) {}

  /** Gộp món cùng phòng + danh mục + block thành một slot (vd 4 ghế ăn cùng mẫu → một sản phẩm, số lượng 4). */
  slotsOf(scope: readonly DesignElement[]): ScopeSlot[] {
    return groupSlots(scope);
  }

  /**
   * Lý do theo mẫu khi không có LLM: tổng tiền so ngân sách + nhóm màu / chất liệu chung của đa số món.
   */
  fallbackReason(combo: AssembledCombo, scopeBudget: Decimal): string {
    return fallbackReason(
      combo,
      scopeBudget,
      this.knowledge.attributeOptions(),
    );
  }

  // ---------- Phạm vi, ngân sách ----------

  /**
   * Món trong phạm vi: theo phòng hoặc theo id; chỉ món phải chọn sản phẩm có danh mục; bỏ món đã chọn (trừ
   * `includeChosen`).
   * @throws BadRequestError `INVALID_RECOMMENDATION_SCOPE`
   * @throws BusinessRuleError `NOTHING_TO_RECOMMEND`
   */
  selectScope(
    elements: readonly DesignElement[],
    input: RecommendInput,
  ): DesignElement[] {
    if (!input.roomId === !input.elementIds.length) {
      throw new BadRequestError(
        'INVALID_RECOMMENDATION_SCOPE',
        'Gửi đúng một trong roomId hoặc elementIds',
      );
    }
    let picked: DesignElement[];
    if (input.roomId) {
      picked = elements.filter((e) => e.roomId === input.roomId);
      if (!picked.length) {
        throw new BadRequestError(
          'INVALID_RECOMMENDATION_SCOPE',
          'Phòng không có món nào trong bản này',
          { roomId: input.roomId },
        );
      }
    } else {
      const byId = new Map(elements.map((e) => [e.id, e]));
      const invalid = input.elementIds.filter((id) => !byId.has(id));
      if (invalid.length) {
        throw new BadRequestError(
          'INVALID_RECOMMENDATION_SCOPE',
          'Món không thuộc bản này',
          { invalidElementIds: invalid },
        );
      }
      picked = [...new Set(input.elementIds)].map(
        (id) => byId.get(id) as DesignElement,
      );
    }
    const scope = picked.filter(
      (e) =>
        CHOOSABLE_ELEMENT_TYPES.includes(e.elementType) &&
        e.categoryId !== null &&
        (input.includeChosen || !e.selection),
    );
    if (!scope.length) {
      throw new BusinessRuleError(
        'NOTHING_TO_RECOMMEND',
        input.includeChosen
          ? 'Không có món nội thất / đèn / trang trí có danh mục trong phạm vi'
          : 'Mọi món trong phạm vi đã chọn sản phẩm (gửi includeChosen để gợi ý lại)',
        { roomId: input.roomId },
      );
    }
    return scope;
  }

  /**
   * Mỗi phòng một người sửa: Member chỉ phòng được giao; Lead không gợi ý cho phòng đang giao cho Member.
   * @throws ForbiddenError `ROOM_NOT_ASSIGNED` | `ROOM_ASSIGNED_TO_MEMBER`
   */
  async assertScopeAllowed(
    project: Project,
    actor: AuthUser,
    scope: readonly DesignElement[],
  ): Promise<void> {
    const access = await this.projects.getProjectAccess(project, actor);
    if (access.isLead) {
      const memberRooms =
        await this.projects.findRoomIdsAssignedToMembers(project);
      const roomIds = uniqueRoomIds(scope).filter((id) => memberRooms.has(id));
      if (roomIds.length) {
        throw new ForbiddenError(
          'ROOM_ASSIGNED_TO_MEMBER',
          'Phòng đang giao cho Member, Lead muốn tự chọn thì giao phòng cho chính mình',
          { roomIds },
        );
      }
      return;
    }
    const assigned = new Set(access.roomIds);
    const outside = scope.filter((e) => !e.roomId || !assigned.has(e.roomId));
    if (outside.length) {
      throw new ForbiddenError(
        'ROOM_NOT_ASSIGNED',
        'Chỉ gợi ý được cho món trong phòng bạn được giao',
        {
          roomIds: uniqueRoomIds(outside),
          elementIds: outside.map((e) => e.id),
        },
      );
    }
  }

  /**
   * Ngân sách phần gợi ý: Designer nhập, hoặc `còn lại = budget_max × (1 + dung sai) − phí thiết kế − món đã chọn ngoài
   * phạm vi`, chia theo giá trung vị danh mục của mọi món còn trống (cả bản) để một phòng không dùng hết ngân sách.
   * Ghi ngân sách từng slot (theo cùng trọng số).
   */
  async allocateBudget(
    elements: readonly DesignElement[],
    scope: readonly DesignElement[],
    slots: ScopeSlot[],
    brief: ProjectAiBrief,
    designFee: string,
    requested: string | null,
  ): Promise<{ scopeBudget: Decimal; projectRemaining: Decimal }> {
    const inScope = new Set(scope.map((e) => e.id));
    const chosenOutside = ProductSelection.totalOf(
      elements.map((e) =>
        !inScope.has(e.id) && e.selection ? e.selection : null,
      ),
    );
    const limit = new Decimal(brief.budgetMax).times(
      new Decimal(brief.budgetTolerancePercent).div(100).plus(1),
    );
    const projectRemaining = limit.minus(designFee).minus(chosenOutside);

    const open = elements.filter(
      (e) =>
        inScope.has(e.id) ||
        (CHOOSABLE_ELEMENT_TYPES.includes(e.elementType) &&
          e.categoryId !== null &&
          !e.selection),
    );
    const medians = await this.products.findChoosablePriceMedians([
      ...new Set(open.flatMap((e) => (e.categoryId ? [e.categoryId] : []))),
    ]);
    const weightOf = (e: DesignElement) =>
      new Decimal((e.categoryId && medians.get(e.categoryId)) || 0);
    const openWeight = open.reduce(
      (s, e) => s.plus(weightOf(e)),
      new Decimal(0),
    );
    for (const slot of slots) {
      slot.weight = slot.elements.reduce(
        (s, e) => s.plus(weightOf(e)),
        new Decimal(0),
      );
    }
    const scopeWeight = slots.reduce(
      (s, x) => s.plus(x.weight),
      new Decimal(0),
    );

    const scopeBudget = requested
      ? new Decimal(requested)
      : openWeight.gt(0)
        ? Decimal.max(projectRemaining, 0).times(scopeWeight).div(openWeight)
        : new Decimal(0);
    for (const slot of slots) {
      slot.budget = scopeWeight.gt(0)
        ? scopeBudget.times(slot.weight).div(scopeWeight)
        : scopeBudget.div(slots.length);
    }
    return { scopeBudget, projectRemaining };
  }

  // ---------- Ứng viên ----------

  /**
   * Ứng viên mỗi slot: RAG lai theo danh mục (câu tìm = danh mục + phong cách ưa thích + phòng + ghi chú), bỏ sản phẩm
   * không vừa kích thước; thiếu thì bù từ catalog (rẻ trước). Kèm nhóm màu / chất liệu / embedding để chấm hài hòa;
   * "neo" = món đã chọn sẵn cùng phòng (ngoài phạm vi).
   */
  async buildCandidates(
    version: DesignVersion,
    elements: readonly DesignElement[],
    scope: readonly DesignElement[],
    slots: readonly ScopeSlot[],
    brief: ProjectAiBrief,
    note: string | null,
  ): Promise<{
    comboSlots: ComboSlot[];
    details: Map<string, Product>;
    anchors: ComboFeatures[];
  }> {
    const rooms = new Map((brief.apartment?.rooms ?? []).map((r) => [r.id, r]));
    const searched = await this.knowledge.searchProductCandidates(
      slots.map((slot) => {
        const room = slot.roomId ? rooms.get(slot.roomId) : undefined;
        const query = [
          slot.categoryName,
          brief.preferredStyle ? `phong cách ${brief.preferredStyle.name}` : '',
          room ? `cho ${room.name}` : '',
          room?.purpose ? `công năng ${clip(room.purpose, 200)}` : '',
          note ?? '',
        ]
          .filter(Boolean)
          .join(', ');
        return {
          query,
          filter: { categoryCode: slot.categoryCode },
          limit: SEARCH_CANDIDATES,
        };
      }),
    );
    const details = new Map(
      (
        await this.products.findChoosableWithDetails([
          ...new Set(searched.flat().map((c) => c.sourceId)),
        ])
      ).map((p) => [p.id, p]),
    );

    // Mỗi slot: ứng viên RAG vừa kích thước; thiếu → bù từ catalog.
    const ranked = slots.map((slot, i) => {
      const fit = fitChecker(version, slot);
      const hits = searched[i].filter((c) => {
        const p = details.get(c.sourceId);
        return p && fit(p);
      });
      const top = hits[0]?.score || 1;
      return {
        slot,
        fit,
        options: hits.map((c) => ({
          productId: c.sourceId,
          relevance: c.score / top,
        })),
      };
    });
    const needFallback = ranked.filter(
      (r) => r.options.length < MIN_FITTING_OPTIONS,
    );
    if (needFallback.length) {
      const pages = await Promise.all(
        needFallback.map((r) =>
          this.products.searchChoosableByCategory(r.slot.categoryId, {
            page: 1,
            limit: FALLBACK_CANDIDATES,
          }),
        ),
      );
      const missing = pages
        .flatMap((p) => p.items.map((x) => x.id))
        .filter((id) => !details.has(id));
      for (const p of await this.products.findChoosableWithDetails([
        ...new Set(missing),
      ])) {
        details.set(p.id, p);
      }
      needFallback.forEach((r, i) => {
        const seen = new Set(r.options.map((o) => o.productId));
        for (const item of pages[i].items) {
          const p = details.get(item.id);
          if (!p || seen.has(p.id) || !r.fit(p)) continue;
          r.options.push({ productId: p.id, relevance: FALLBACK_RELEVANCE });
          seen.add(p.id);
          if (r.options.length >= SEARCH_CANDIDATES) break;
        }
      });
    }

    const inScope = new Set(scope.map((e) => e.id));
    const scopeRooms = new Set(uniqueRoomIds(scope));
    const anchorProductIds = elements.flatMap((e) =>
      !inScope.has(e.id) && e.selection && e.roomId && scopeRooms.has(e.roomId)
        ? [e.selection.productId]
        : [],
    );
    const features = new Map(
      (
        await this.knowledge.findProductFeatures([
          ...new Set([
            ...ranked.flatMap((r) => r.options.map((o) => o.productId)),
            ...anchorProductIds,
          ]),
        ])
      ).map((f) => [f.productId, f]),
    );
    const styleCode = brief.preferredStyle?.code ?? null;
    const comboSlots = ranked.map(({ slot, options }): ComboSlot => ({
      elementIds: slot.elements.map((e) => e.id),
      quantity: slot.elements.length,
      budget: slot.budget.toFixed(2),
      options: options.map((o): ComboOption => {
        const p = details.get(o.productId) as Product;
        return {
          productId: p.id,
          productName: p.name,
          price: p.price,
          relevance: o.relevance,
          styleMatch:
            styleCode !== null &&
            (p.styles ?? []).some((ps) => ps.style?.code === styleCode),
          ...featuresOf(features.get(p.id)),
        };
      }),
    }));
    const anchors = [...new Set(anchorProductIds)].map((id) =>
      featuresOf(features.get(id)),
    );
    return { comboSlots, details, anchors };
  }

  // ---------- LLM ----------

  /** Một lời gọi LLM xếp hạng + viết lý do; lỗi / output không dùng được → `null` (bên gọi dùng thứ tự + lý do mẫu). */
  async rankWithLlm(
    template: PromptTemplate,
    combos: readonly AssembledCombo[],
    details: ReadonlyMap<string, Product>,
    brief: ProjectAiBrief,
    surveyNotes: SurveyNotes | null,
    scopeData: string,
  ): Promise<LlmResult | null> {
    const attributes = this.knowledge.attributeOptions();
    const instructions = template.render({
      projectBrief: formatBrief(brief, surveyNotes),
      scopeData,
      comboData: combos
        .map((c, i) => comboText(i, c, details, attributes))
        .join('\n\n'),
    });
    let raw = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let incomplete = false;
    try {
      for await (const chunk of this.model.streamTurn({
        instructions,
        input: [
          {
            type: 'message',
            role: 'user',
            content:
              'Xếp hạng các phương án và viết lý do theo đúng định dạng đầu ra.',
          },
        ],
        tools: [],
        previousTurnId: null,
        maxOutputTokens: LLM_MAX_OUTPUT_TOKENS,
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      })) {
        if (chunk.type === 'text-delta') raw += chunk.text;
        if (chunk.type === 'done') {
          inputTokens = chunk.inputTokens;
          outputTokens = chunk.outputTokens;
          incomplete = chunk.incomplete;
        }
      }
    } catch (error) {
      this.logger.warn(`LLM xếp hạng combo lỗi: ${errorMessage(error)}`);
      return null;
    }
    const parsed = incomplete ? null : parseRanking(raw, combos.length);
    if (!parsed) {
      this.logger.warn(
        `LLM trả output xếp hạng combo không dùng được${incomplete ? ' (bị cắt)' : ''}`,
      );
      return null;
    }
    return { ...parsed, raw, inputTokens, outputTokens };
  }

  /** Phạm vi gợi ý dạng văn bản cho prompt (phòng, ngân sách phần này, món đã chọn sẵn, ghi chú Designer). */
  scopeText(
    scope: readonly DesignElement[],
    brief: ProjectAiBrief,
    elements: readonly DesignElement[],
    budget: { scopeBudget: Decimal; projectRemaining: Decimal },
    input: RecommendInput,
  ): string {
    const rooms = new Map((brief.apartment?.rooms ?? []).map((r) => [r.id, r]));
    const roomIds = uniqueRoomIds(scope);
    const lines = [
      `- Phòng: ${
        roomIds
          .map((id) => {
            const r = rooms.get(id);
            return r
              ? `${r.name} (${r.roomType}${r.area ? `, ${r.area} m²` : ''}${r.purpose ? `, công năng: ${clip(r.purpose, 300)}` : ''})`
              : null;
          })
          .filter(Boolean)
          .join('; ') || 'không rõ'
      }`,
      `- Số món cần chọn: ${scope.length}`,
      `- Ngân sách phần này: ${formatVnd(budget.scopeBudget.toFixed(2))} (${
        input.budgetMax
          ? 'Designer nhập'
          : `chia từ ngân sách dự án còn lại ${formatVnd(budget.projectRemaining.toFixed(2))}`
      })`,
    ];
    const inScope = new Set(scope.map((e) => e.id));
    const scopeRooms = new Set(roomIds);
    const chosen = elements.filter(
      (e) =>
        !inScope.has(e.id) &&
        e.selection?.product &&
        e.roomId &&
        scopeRooms.has(e.roomId),
    );
    if (chosen.length) {
      lines.push(
        `- Đã chọn sẵn trong phòng: ${chosen
          .map((e) => {
            const p = e.selection?.product;
            const extra = p
              ? [p.material, p.colorName].filter(Boolean).join(', ')
              : '';
            return `${p?.name ?? e.name}${extra ? ` (${extra})` : ''}`;
          })
          .join('; ')}`,
      );
    }
    if (input.note)
      lines.push(`- Yêu cầu của Designer: ${clip(input.note, 500)}`);
    return lines.join('\n');
  }
}

// ---------- Hàm thuần ----------

/** Gộp món cùng phòng + danh mục + block thành một slot (vd 4 ghế ăn cùng mẫu → một sản phẩm, số lượng 4). */
function groupSlots(scope: readonly DesignElement[]): ScopeSlot[] {
  const groups = new Map<string, ScopeSlot>();
  for (const e of scope) {
    const key = `${e.roomId ?? '-'}|${e.categoryId}|${e.blockName}`;
    const slot = groups.get(key);
    if (slot) {
      slot.elements.push(e);
    } else {
      groups.set(key, {
        elements: [e],
        categoryId: e.categoryId as string,
        categoryCode: e.category?.code ?? '',
        categoryName: e.category?.name ?? e.name,
        roomId: e.roomId,
        weight: new Decimal(0),
        budget: new Decimal(0),
      });
    }
  }
  return [...groups.values()];
}

/** Sản phẩm vừa chỗ của mọi món trong slot (kích thước nhỏ nhất của nhóm, chiều cao tường của tầng). */
function fitChecker(
  version: DesignVersion,
  slot: ScopeSlot,
): (p: Product) => boolean {
  const minOf = (values: (number | null)[]) => {
    const known = values.filter((v): v is number => v !== null);
    return known.length ? Math.min(...known) : null;
  };
  const room = {
    widthMm: minOf(slot.elements.map((e) => e.widthMm)),
    depthMm: minOf(slot.elements.map((e) => e.depthMm)),
  };
  const wallHeight = DesignVersion.sceneOf(
    version.sceneJson,
    slot.elements[0].floorId,
  )?.wallHeight;
  const wallHeightMm =
    typeof wallHeight === 'number' ? Math.round(wallHeight * 1000) : null;
  return (p) => {
    const fit = DesignElement.fitOf(room, p, wallHeightMm);
    return fit === 'FITS' || fit === 'UNKNOWN';
  };
}

function featuresOf(f: ProductChunkFeatures | undefined): ComboFeatures {
  return {
    colorFamilies: f?.colorFamilies ?? [],
    materialFamilies: f?.materialFamilies ?? [],
    embedding: f?.embedding ?? null,
  };
}

export function uniqueRoomIds(elements: readonly DesignElement[]): string[] {
  return [...new Set(elements.flatMap((e) => (e.roomId ? [e.roomId] : [])))];
}

/** Một phương án dạng văn bản cho prompt (chỉ dữ liệu thật của sản phẩm). */
function comboText(
  index: number,
  combo: AssembledCombo,
  details: ReadonlyMap<string, Product>,
  attributes: AttributeOptions | null,
): string {
  const lines = [
    `[${index}] ${VARIANT_LABELS[combo.label]}: tổng ${formatVnd(combo.totalPrice)}, ${
      combo.withinBudget
        ? 'trong ngân sách phần này'
        : 'vượt ngân sách phần này'
    }`,
  ];
  combo.items.forEach((item, i) => {
    const p = details.get(item.productId);
    const pick = combo.picks[i];
    const facts = [
      p?.category?.name,
      p?.brand ? `thương hiệu ${p.brand}` : null,
      p?.material ? `chất liệu ${p.material}` : null,
      p?.colorName ? `màu ${p.colorName}` : null,
      pick.colorFamilies.length
        ? `nhóm màu ${familyLabels(pick.colorFamilies, attributes?.colors)}`
        : null,
      pick.materialFamilies.length
        ? `nhóm chất liệu ${familyLabels(pick.materialFamilies, attributes?.materials)}`
        : null,
      (p?.styles ?? []).length
        ? `phong cách ${(p?.styles ?? []).flatMap((s) => (s.style ? [s.style.name] : [])).join(', ')}`
        : null,
      `đơn giá ${formatVnd(item.priceAtRecommend)}`,
      item.quantity > 1 ? `số lượng ${item.quantity}` : null,
    ].filter(Boolean);
    lines.push(`  - ${item.productName}: ${facts.join('; ')}`);
  });
  return lines.join('\n');
}

/** Lý do theo mẫu khi không có LLM: tổng tiền so ngân sách + nhóm màu / chất liệu chung của đa số món. */
function fallbackReason(
  combo: AssembledCombo,
  scopeBudget: Decimal,
  attributes: AttributeOptions | null,
): string {
  const common = (pick: (o: ComboOption) => readonly string[]) => {
    const withData = combo.picks.filter((o) => pick(o).length);
    if (withData.length < 2) return [];
    const counts = new Map<string, number>();
    for (const o of withData) {
      for (const code of new Set(pick(o))) {
        counts.set(code, (counts.get(code) ?? 0) + 1);
      }
    }
    return [...counts]
      .filter(([, n]) => n * 2 >= withData.length)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([code]) => code);
  };
  const colors = common((o) => o.colorFamilies);
  const materials = common((o) => o.materialFamilies);
  const parts = [
    `${VARIANT_LABELS[combo.label]}: tổng ${formatVnd(combo.totalPrice)}, ${
      combo.withinBudget ? 'trong' : 'vượt'
    } ngân sách phần này (${formatVnd(scopeBudget.toFixed(2))})`,
  ];
  if (colors.length) {
    parts.push(`tông ${familyLabels(colors, attributes?.colors)}`);
  }
  if (materials.length) {
    parts.push(
      `chất liệu chủ đạo ${familyLabels(materials, attributes?.materials)}`,
    );
  }
  return `${parts.join('; ')}.`;
}

function familyLabels(
  codes: readonly string[],
  options: readonly { code: string; label: string }[] | undefined,
): string {
  return codes
    .map((c) => options?.find((o) => o.code === c)?.label ?? c)
    .join(', ');
}

/**
 * Đọc JSON `{ ranking, reasons }` của LLM: `ranking` phải là hoán vị của 0..n-1 (sai → thứ tự gốc); lý do rỗng / chỉ số
 * sai bị bỏ, dài quá thì cắt. Không có gì dùng được → `null`.
 */
function parseRanking(
  raw: string,
  n: number,
): { ranking: number[]; reasons: Map<number, string> } | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const { ranking, reasons } = data as { ranking?: unknown; reasons?: unknown };
  const validRanking =
    Array.isArray(ranking) &&
    ranking.length === n &&
    new Set(ranking).size === n &&
    ranking.every((i) => Number.isInteger(i) && i >= 0 && i < n);
  const reasonMap = new Map<number, string>();
  if (Array.isArray(reasons)) {
    for (const r of reasons as unknown[]) {
      if (typeof r !== 'object' || r === null) continue;
      const { index, reason } = r as { index?: unknown; reason?: unknown };
      if (
        typeof index === 'number' &&
        Number.isInteger(index) &&
        index >= 0 &&
        index < n &&
        typeof reason === 'string' &&
        reason.trim()
      ) {
        reasonMap.set(index, clip(reason, REASON_MAX_CHARS));
      }
    }
  }
  if (!validRanking && !reasonMap.size) return null;
  return {
    ranking: validRanking
      ? (ranking as number[])
      : Array.from({ length: n }, (_, i) => i),
    reasons: reasonMap,
  };
}

function clip(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
