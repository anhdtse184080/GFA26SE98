export const CONTRACT_PDF_RENDERER = Symbol('CONTRACT_PDF_RENDERER');

/** Thông tin in trên trang "chứng nhận ký điện tử". */
export interface SignatureCertificateData {
  contractNo: string;
  projectCode: string;
  /** SHA-256 (hex) của PDF chưa ký tại thời điểm ký. */
  documentHash: string;
  signerName: string;
  signerEmail: string;
  signedAt: Date;
  ipAddress: string | null;
}

/** Xử lý file PDF hợp đồng (pdf-lib). */
export interface ContractPdfRenderer {
  /** PDF đọc được, không mã hóa, có ít nhất một trang. */
  isReadablePdf(pdf: Buffer): Promise<boolean>;
  /** Trả PDF mới = file gốc (đã có chữ ký công ty) + một trang chứng nhận customer ký. */
  appendSignaturePage(
    pdf: Buffer,
    data: SignatureCertificateData,
  ): Promise<Buffer>;
}
