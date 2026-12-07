import type { CostCategory } from '../../catalog/entities/product-category.entity.js';
import type { MilestoneStatus } from '../../contracts/entities/payment-milestone.entity.js';
import type {
  DesignAsset,
  DesignAssetType,
} from '../../designs/entities/design-asset.entity.js';
import type { ProductUnit } from '../../products/entities/product.entity.js';
import type { QuotationItem } from '../entities/quotation-item.entity.js';
import type { HandoverDetail, HandoverStatus } from '../handover.service.js';
import type {
  CostBreakdown,
  Quotation,
  QuotationCancelReason,
  QuotationStatus,
} from '../entities/quotation.entity.js';

export class QuotationItemResponseDto {
  id: string;
  productSelectionId: string;
  productId: string;
  supplierId: string;
  supplierName: string | null;
  productName: string;
  costCategory: CostCategory;
  unit: ProductUnit;
  /** dạng string 2 chữ số thập phân */
  quantity: string;
  /** VND, giá lúc chọn sản phẩm */
  unitPrice: string;
  lineTotal: string;

  static from(i: QuotationItem): QuotationItemResponseDto {
    return Object.assign(new QuotationItemResponseDto(), {
      id: i.id,
      productSelectionId: i.productSelectionId,
      productId: i.productId,
      supplierId: i.supplierId,
      supplierName: i.supplier?.companyName ?? null,
      productName: i.productNameSnapshot,
      costCategory: i.costCategory,
      unit: i.unit,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      lineTotal: i.lineTotal,
    });
  }
}

/** Ngân sách của dự án lúc tạo báo giá; `withinBudget`: `totalAmount ≤ max × (1 + tolerancePercent/100)`. */
export class QuotationBudgetDto {
  min: string;
  max: string;
  tolerancePercent: string;
  /** `max × (1 + tolerancePercent/100)` */
  limit: string;
}

export class QuotationSummaryResponseDto {
  id: string;
  quotationNo: string;
  revisionNo: number;
  designVersionId: string;
  status: QuotationStatus;
  productsSubtotal: string;
  designFee: string;
  totalAmount: string;
  withinBudget: boolean;
  /** `YYYY-MM-DD` */
  validUntil: string | null;
  createdAt: Date;
  acceptedAt: Date | null;
  /**
   * Báo giá CHANGES_REQUESTED bị hủy vì khách mở lại bản mặt bằng → `LAYOUT_REOPENED` (không phải khách yêu cầu đổi
   * báo giá, không tính vào `changeRequestsUsed`); còn lại null.
   */
  cancelReason: QuotationCancelReason | null;

  static fill<T extends QuotationSummaryResponseDto>(
    target: T,
    q: Quotation,
  ): T {
    return Object.assign(target, {
      id: q.id,
      quotationNo: q.quotationNo,
      revisionNo: q.revisionNo,
      designVersionId: q.designVersionId,
      status: q.status,
      productsSubtotal: q.productsSubtotal,
      designFee: q.designFee,
      totalAmount: q.totalAmount,
      withinBudget: q.withinBudget,
      validUntil: q.validUntil,
      createdAt: q.createdAt,
      acceptedAt: q.acceptedAt,
      cancelReason: q.cancelReason ?? null,
    });
  }

  static from(q: Quotation): QuotationSummaryResponseDto {
    return QuotationSummaryResponseDto.fill(
      new QuotationSummaryResponseDto(),
      q,
    );
  }
}

export class QuotationResponseDto extends QuotationSummaryResponseDto {
  projectId: string;
  /** Tổng theo nhóm: FURNITURE, FINISHING, LIGHTING, DECOR, DESIGN_FEE, OTHER */
  costBreakdown: CostBreakdown;
  budget: QuotationBudgetDto;
  items: QuotationItemResponseDto[];
  /**
   * Số lần khách đã yêu cầu đổi báo giá trong vòng 3D hiện tại (mở lại bản 2D rồi duyệt lại → vòng mới, tính lại từ 0;
   * báo giá bị hủy do mở lại bản 2D không tính).
   */
  changeRequestsUsed: number;
  /**
   * Giới hạn yêu cầu đổi báo giá mỗi vòng 3D (= `contracts.max_revisions_per_stage`). `changeRequestsUsed ≥
   * changeRequestLimit` → yêu cầu đổi bị 422 QUOTATION_CHANGE_LIMIT_REACHED (vẫn chấp nhận được).
   */
  changeRequestLimit: number;

  static fromDetail(
    q: Quotation,
    items: readonly QuotationItem[],
    budgetLimit: string,
    changeRequests: { used: number; limit: number },
  ): QuotationResponseDto {
    return Object.assign(
      QuotationSummaryResponseDto.fill(new QuotationResponseDto(), q),
      {
        projectId: q.designVersion?.projectId ?? null,
        costBreakdown: q.costBreakdown,
        budget: Object.assign(new QuotationBudgetDto(), {
          min: q.budgetMinSnapshot,
          max: q.budgetMaxSnapshot,
          tolerancePercent: q.tolerancePercentSnapshot,
          limit: budgetLimit,
        }),
        items: items.map((i) => QuotationItemResponseDto.from(i)),
        changeRequestsUsed: changeRequests.used,
        changeRequestLimit: changeRequests.limit,
      },
    );
  }
}

export class HandoverAssetResponseDto {
  id: string;
  assetType: DesignAssetType;
  fileName: string;
  mimeType: string;
  /** byte, dạng string (BIGINT) */
  sizeBytes: string;
  uploadedById: string;
  createdAt: Date;

  static from(a: DesignAsset): HandoverAssetResponseDto {
    return Object.assign(new HandoverAssetResponseDto(), {
      id: a.id,
      assetType: a.assetType,
      fileName: a.fileName,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      uploadedById: a.uploadedById,
      createdAt: a.createdAt,
    });
  }
}

/** Đợt thanh toán bàn giao (FINAL_PACKAGE). */
export class HandoverMilestoneDto {
  id: string;
  name: string;
  status: MilestoneStatus;
  /** VND */
  amount: string;
  reviewDeadline: Date | null;
  approvedAt: Date | null;
  paidAt: Date | null;
}

export class HandoverRevisionRequestResponseDto {
  id: string;
  content: string;
  createdAt: Date;
}

/**
 * Hồ sơ bàn giao của bản RENDER_3D cuối. `status` suy ra từ đợt FINAL_PACKAGE: APPROVED (đã duyệt bản này) →
 * SUBMITTED (có `reviewDeadline`) → CHANGES_REQUESTED (khách yêu cầu sửa hồ sơ) → NOT_SUBMITTED.
 */
export class HandoverResponseDto {
  designVersionId: string;
  projectId: string;
  quotationId: string;
  status: HandoverStatus;
  milestone: HandoverMilestoneDto;
  latestRevisionRequest: HandoverRevisionRequestResponseDto | null;
  /** Ảnh render, model 3D, tài liệu; DXF tải ở `GET /design-versions/:id/file` */
  assets: HandoverAssetResponseDto[];

  static from(d: HandoverDetail): HandoverResponseDto {
    const m = d.milestone;
    const r = d.latestRevisionRequest;
    return Object.assign(new HandoverResponseDto(), {
      designVersionId: d.version.id,
      projectId: d.version.projectId,
      quotationId: d.quotation.id,
      status: d.status,
      milestone: Object.assign(new HandoverMilestoneDto(), {
        id: m.id,
        name: m.name,
        status: m.status,
        amount: m.amount,
        reviewDeadline: m.reviewDeadline,
        approvedAt: m.approvedAt,
        paidAt: m.paidAt,
      }),
      latestRevisionRequest: r
        ? Object.assign(new HandoverRevisionRequestResponseDto(), {
            id: r.id,
            content: r.content,
            createdAt: r.createdAt,
          })
        : null,
      assets: d.assets.map((a) => HandoverAssetResponseDto.from(a)),
    });
  }
}
