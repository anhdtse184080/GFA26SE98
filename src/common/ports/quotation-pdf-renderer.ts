export const QUOTATION_PDF_RENDERER = Symbol('QUOTATION_PDF_RENDERER');

/** Một dòng BOM in trong PDF (đã định dạng sẵn để hiển thị). */
export interface QuotationPdfLine {
  /** Tên nhóm hiển thị, vd "Nội thất". */
  group: string;
  name: string;
  supplier: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
}

/** Nội dung báo giá in ra PDF; tiền đã định dạng sẵn (vd `2.000.000 ₫`). */
export interface QuotationPdfData {
  quotationNo: string;
  projectCode: string;
  projectTitle: string;
  customerName: string;
  /** `YYYY-MM-DD` */
  createdDate: string;
  validUntil: string | null;
  status: string;
  lines: QuotationPdfLine[];
  /** Tổng theo nhóm (kể cả phí thiết kế), theo thứ tự hiển thị. */
  breakdown: { label: string; amount: string }[];
  productsSubtotal: string;
  designFee: string;
  totalAmount: string;
  /** vd "Ngân sách 400.000.000 ₫ – 500.000.000 ₫ (±10%)". */
  budget: string;
  withinBudget: boolean;
}

/** Dựng PDF báo giá (pdf-lib). */
export interface QuotationPdfRenderer {
  render(data: QuotationPdfData): Promise<Buffer>;
}
