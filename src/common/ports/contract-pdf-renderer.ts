export const CONTRACT_PDF_RENDERER = Symbol('CONTRACT_PDF_RENDERER');

/**
 * Dấu chỗ ký của khách, đặt sẵn (chữ trắng) trong file Word soạn hợp đồng rồi xuất PDF. Hệ thống tự tìm dấu này:
 * lúc Staff upload (không có → từ chối) và lúc customer ký (đóng khung chữ ký đè lên).
 */
export const CUSTOMER_SIGNATURE_MARKER = '##KY_BEN_A##';

/** Thông tin in trong khung chữ ký, chân trang và trang "chứng nhận ký". IP, hash chỉ lưu ở `contract_signatures`, không in ra. */
export interface SignatureCertificateData {
  contractNo: string;
  projectCode: string;
  signerName: string;
  signerEmail: string;
  signedAt: Date;
}

/** Xử lý file PDF hợp đồng (pdf-lib ghi, unpdf đọc chữ). */
export interface ContractPdfRenderer {
  /** PDF đọc được, không mã hóa, có ít nhất một trang. */
  isReadablePdf(pdf: Buffer): Promise<boolean>;
  /** Số chỗ ký của khách (`CUSTOMER_SIGNATURE_MARKER`) tìm được. File scan không có chữ → 0. */
  countSignatureSlots(pdf: Buffer): Promise<number>;
  /**
   * Trả PDF mới = file gốc (đã có chữ ký công ty) + khung "Chứng nhận ký" tại từng chỗ ký + dòng xác nhận ở chân
   * mỗi trang + một trang chứng nhận. File không có chỗ ký (gửi ký trước v25) → chỉ có chân trang và trang chứng nhận.
   */
  renderSignedContract(
    pdf: Buffer,
    data: SignatureCertificateData,
  ): Promise<Buffer>;
}
