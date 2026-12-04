import { Decimal } from 'decimal.js';
import { suggestedProductCard } from '../ai-knowledge.service.js';
import type {
  AcceptedRecommendation,
  CreatedRecommendation,
  RecommendationView,
} from '../ai-recommendations.service.js';
import type { AiQuota } from '../ai.service.js';
import type { AiConversation } from '../entities/ai-conversation.entity.js';
import type { AiSuggestedProduct } from '../entities/ai-generation.entity.js';
import type {
  AiAttachmentSource,
  AiMessage,
} from '../entities/ai-message.entity.js';
import type {
  AiRecommendationType,
  ComboVariant,
  RecommendationCandidate,
} from '../entities/ai-recommendation.entity.js';
import type { KnowledgeSourceType } from '../entities/knowledge-chunk.entity.js';

export class AiQuotaResponseDto {
  /** Số lượt gọi AI của dự án */
  limit: number;
  used: number;
}

export class AiConversationResponseDto {
  id: string;
  projectId: string;
  /** null = chưa có câu hỏi nào */
  title: string | null;
  createdAt: Date;
  /** Lúc có tin mới nhất */
  updatedAt: Date;

  static from(c: AiConversation): AiConversationResponseDto {
    return {
      id: c.id,
      projectId: c.projectId,
      title: c.title,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }
}

export class AiConversationDetailResponseDto extends AiConversationResponseDto {
  quota: AiQuotaResponseDto;

  static fromWithQuota(
    c: AiConversation,
    quota: AiQuota,
  ): AiConversationDetailResponseDto {
    return {
      id: c.id,
      projectId: c.projectId,
      title: c.title,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      quota,
    };
  }
}

export class AiConversationPageResponseDto {
  items: AiConversationResponseDto[];
  page: number;
  limit: number;
  total: number;
  quota: AiQuotaResponseDto;
}

/** Thẻ sản phẩm AI gợi ý (giá tại lúc gợi ý; giá hiện tại xem ở `GET /products/:id`). */
export class AiSuggestedProductResponseDto {
  id: string;
  name: string;
  /** VND, chuỗi 2 chữ số thập phân */
  price: string;
  unit: string;
  categoryName: string | null;
  supplierName: string | null;
  styleNames: string[];
  /** `/products/:id/thumbnail` hoặc null */
  thumbnailUrl: string | null;

  static from(p: AiSuggestedProduct): AiSuggestedProductResponseDto {
    return {
      id: p.id,
      name: p.name,
      price: p.price,
      unit: p.unit,
      categoryName: p.categoryName,
      supplierName: p.supplierName,
      styleNames: p.styleNames,
      thumbnailUrl: p.hasThumbnail ? `/products/${p.id}/thumbnail` : null,
    };
  }
}

/** Ảnh trong tin AI (v23). */
export class AiMessageAttachmentResponseDto {
  /** Dùng làm `baseImageId` để AI sửa tiếp ảnh này */
  id: string;
  /** `/ai-messages/:messageId/attachments/:id` (cần đăng nhập) */
  url: string;
  mimeType: string;
  sizeBytes: number;
  /** `UPLOAD` = ảnh khách gửi; `AI` = ảnh AI vẽ lại */
  source: AiAttachmentSource;
  /** Ảnh AI: phong cách đã dùng */
  styleId: string | null;
  /** Ảnh AI: ảnh nền đã sửa */
  baseAttachmentId: string | null;
}

export class AiMessageResponseDto {
  id: string;
  conversationId: string;
  /** `USER` | `ASSISTANT` */
  role: string;
  /** Markdown với tin ASSISTANT; tin USER chỉ gửi ảnh thì rỗng */
  content: string;
  /** Tin ASSISTANT: sản phẩm AI đã gợi ý trong câu trả lời */
  products: AiSuggestedProductResponseDto[];
  /** Ảnh phòng khách gửi (tin USER) / ảnh AI vẽ lại theo phong cách (tin ASSISTANT) */
  attachments: AiMessageAttachmentResponseDto[];
  createdAt: Date;

  static from(m: AiMessage): AiMessageResponseDto {
    return {
      id: m.id,
      conversationId: m.conversationId,
      role: m.role,
      content: m.content,
      products: (m.generation?.output?.structured.products ?? []).map((p) =>
        AiSuggestedProductResponseDto.from(p),
      ),
      attachments: (m.attachments ?? []).map((a) => ({
        id: a.id,
        url: `/ai-messages/${m.id}/attachments/${a.id}`,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        source: a.source,
        styleId: a.styleId,
        baseAttachmentId: a.baseAttachmentId,
      })),
      createdAt: m.createdAt,
    };
  }
}

export class AiMessagePageResponseDto {
  /** Mới trước */
  items: AiMessageResponseDto[];
  /** Còn tin cũ hơn (gọi lại với `before` = id tin cuối của `items`) */
  hasMore: boolean;
}

export class KnowledgeIndexStatusResponseDto {
  sourceType: KnowledgeSourceType;
  chunks: number;
  lastIndexedAt: Date;
}

// ---------- Gợi ý combo (v22) ----------

export class AiRecommendationItemResponseDto {
  productId: string;
  /** Tên lúc gợi ý (vẫn có khi sản phẩm đã ngừng bán) */
  productName: string;
  /** Thẻ sản phẩm với giá hiện tại; null = ngừng bán / supplier hết hợp tác */
  product: AiSuggestedProductResponseDto | null;
  available: boolean;
  /** VND lúc gợi ý (tham khảo) */
  priceAtRecommend: string;
  /** VND hiện tại trong catalog; null khi không còn bán */
  currentPrice: string | null;
  /** Số món dùng sản phẩm này */
  quantity: number;
  /** Các món (cùng phòng, danh mục, block) nhận sản phẩm này */
  elementIds: string[];
}

export class AiRecommendationCandidateResponseDto {
  index: number;
  /** `BALANCED` | `SAVING` | `PREMIUM` */
  label: ComboVariant;
  /** Phương án AI xếp phù hợp nhất là index 0 */
  items: AiRecommendationItemResponseDto[];
  /** Tổng lúc gợi ý (VND) */
  totalPrice: string;
  /** Tổng theo giá hiện tại; null khi có sản phẩm không còn bán */
  currentTotalPrice: string | null;
  /** Chất lượng 0..1 (liên quan, đồng bộ màu / chất liệu, phong cách) */
  score: number;
  /** Tổng lúc gợi ý ≤ ngân sách phần gợi ý */
  withinBudget: boolean;
  reason: string;
}

export class AiRecommendationBudgetResponseDto {
  /** Ngân sách cho phần gợi ý (VND) */
  scopeBudget: string;
  /** `PROJECT` = chia từ ngân sách dự án; `REQUEST` = Designer nhập */
  source: 'PROJECT' | 'REQUEST';
  /** Ngân sách dự án còn cho sản phẩm (sau phí thiết kế, món đã chọn ngoài phạm vi); có thể âm */
  projectRemaining: string;
}

export class AiRecommendationResponseDto {
  id: string;
  projectId: string;
  designVersionId: string;
  type: AiRecommendationType;
  /** Lượt gọi AI xếp hạng / viết lý do; null = LLM lỗi, lý do theo mẫu (không tính lượt) */
  generationId: string | null;
  roomId: string | null;
  note: string | null;
  includeChosen: boolean;
  /** Món trong phạm vi gợi ý */
  designElementIds: string[];
  /** Món không tìm được sản phẩm phù hợp */
  unfilledElementIds: string[];
  budget: AiRecommendationBudgetResponseDto;
  candidates: AiRecommendationCandidateResponseDto[];
  acceptedCandidateIndex: number | null;
  createdAt: Date;

  static from(view: RecommendationView): AiRecommendationResponseDto {
    const r = view.recommendation;
    return {
      id: r.id,
      projectId: r.projectId,
      designVersionId: r.designVersionId,
      type: r.type,
      generationId: r.generationId,
      roomId: r.constraints.roomId,
      note: r.constraints.note,
      includeChosen: r.constraints.includeChosen,
      designElementIds: r.designElementIds,
      unfilledElementIds: r.constraints.unfilledElementIds,
      budget: {
        scopeBudget: r.constraints.scopeBudget,
        source: r.constraints.budgetSource,
        projectRemaining: r.constraints.projectRemaining,
      },
      candidates: r.candidates.map((c, index) =>
        candidateResponse(c, index, view),
      ),
      acceptedCandidateIndex: r.acceptedCandidateIndex,
      createdAt: r.createdAt,
    };
  }
}

function candidateResponse(
  c: RecommendationCandidate,
  index: number,
  view: RecommendationView,
): AiRecommendationCandidateResponseDto {
  const items = c.items.map((i): AiRecommendationItemResponseDto => {
    const product = view.products.get(i.productId) ?? null;
    return {
      productId: i.productId,
      productName: i.productName,
      product: product
        ? AiSuggestedProductResponseDto.from(suggestedProductCard(product))
        : null,
      available: product !== null,
      priceAtRecommend: i.priceAtRecommend,
      currentPrice: product?.price ?? null,
      quantity: i.quantity,
      elementIds: i.elementIds,
    };
  });
  const currentTotalPrice = items.every((i) => i.currentPrice !== null)
    ? items
        .reduce(
          (sum, i) =>
            sum.plus(new Decimal(i.currentPrice as string).times(i.quantity)),
          new Decimal(0),
        )
        .toFixed(2)
    : null;
  return {
    index,
    label: c.label,
    items,
    totalPrice: c.totalPrice,
    currentTotalPrice,
    score: c.score,
    withinBudget: c.withinBudget,
    reason: c.reason,
  };
}

export class CreatedAiRecommendationResponseDto extends AiRecommendationResponseDto {
  /** Hạn mức AI của dự án sau lần gợi ý */
  quota: AiQuotaResponseDto;

  static fromCreated(
    created: CreatedRecommendation,
  ): CreatedAiRecommendationResponseDto {
    return Object.assign(AiRecommendationResponseDto.from(created), {
      quota: created.quota,
    });
  }
}

export class AiRecommendationPageResponseDto {
  /** Mới nhất trước */
  items: AiRecommendationResponseDto[];
  page: number;
  limit: number;
  total: number;
}

export class AiRecommendationSelectionResponseDto {
  elementId: string;
  productId: string;
}

export class AcceptedAiRecommendationResponseDto {
  recommendation: AiRecommendationResponseDto;
  /**
   * Áp vào editor rồi lưu bằng `POST /design-versions/:id/edits` (mỗi selection kèm `recommendationId` = id gợi ý);
   * Member lưu vào nháp phòng (`PUT /design-versions/:id/room-drafts/:roomId`)
   */
  selections: AiRecommendationSelectionResponseDto[];
  /** Sản phẩm của phương án đã ngừng bán (không có trong `selections`) */
  unavailableProductIds: string[];

  static from(a: AcceptedRecommendation): AcceptedAiRecommendationResponseDto {
    return {
      recommendation: AiRecommendationResponseDto.from(a),
      selections: a.selections,
      unavailableProductIds: a.unavailableProductIds,
    };
  }
}
