import type { AiQuota } from '../ai.service.js';
import type { AiConversation } from '../entities/ai-conversation.entity.js';
import type { AiSuggestedProduct } from '../entities/ai-generation.entity.js';
import type { AiMessage } from '../entities/ai-message.entity.js';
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

export class AiMessageResponseDto {
  id: string;
  conversationId: string;
  /** `USER` | `ASSISTANT` */
  role: string;
  /** Markdown với tin ASSISTANT */
  content: string;
  /** Tin ASSISTANT: sản phẩm AI đã gợi ý trong câu trả lời */
  products: AiSuggestedProductResponseDto[];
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
