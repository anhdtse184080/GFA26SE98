import type { CostCategory } from '../../catalog/entities/product-category.entity.js';
import type { ProductUnit } from '../../products/entities/product.entity.js';
import type { QuotationItem } from '../entities/quotation-item.entity.js';
import type {
  CostBreakdown,
  Quotation,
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

  static fromDetail(
    q: Quotation,
    items: readonly QuotationItem[],
    budgetLimit: string,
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
      },
    );
  }
}
