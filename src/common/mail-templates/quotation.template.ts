import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface QuotationSentParams {
  fullName: string;
  quotationNo: string;
  projectTitle: string;
  /** Đã định dạng sẵn, vd `2.000.000 ₫`. */
  totalAmount: string;
  /** `YYYY-MM-DD` */
  validUntil: string;
}

/** Báo customer: Staff đã gửi báo giá, vào dự án để xem, chấp nhận hoặc yêu cầu đổi. */
export function quotationSentEmail(params: QuotationSentParams): MailContent {
  const subject = `Báo giá ${params.quotationNo} – dự án ${params.projectTitle}`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Báo giá <strong>${escapeHtml(params.quotationNo)}</strong> của dự án <strong>${escapeHtml(params.projectTitle)}</strong> đã sẵn sàng, tổng <strong>${escapeHtml(params.totalAmount)}</strong>, hiệu lực đến ${escapeHtml(params.validUntil)}.</p>
    <p>Vui lòng đăng nhập hệ thống, mở dự án để xem chi tiết, chấp nhận hoặc yêu cầu đổi.</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Báo giá ${params.quotationNo} của dự án ${params.projectTitle} đã sẵn sàng, tổng ${params.totalAmount}, hiệu lực đến ${params.validUntil}.`,
    '',
    'Vui lòng đăng nhập hệ thống, mở dự án để xem chi tiết, chấp nhận hoặc yêu cầu đổi.',
  ].join('\n');
  return { subject, html, text };
}

export interface QuotationResponseParams {
  fullName: string;
  quotationNo: string;
  projectTitle: string;
  customerName: string;
  accepted: boolean;
  /** Lý do khi khách yêu cầu đổi. */
  reason: string | null;
}

/** Báo Staff phụ trách: khách đã chấp nhận / yêu cầu đổi báo giá. */
export function quotationResponseEmail(
  params: QuotationResponseParams,
): MailContent {
  const action = params.accepted ? 'đã chấp nhận' : 'yêu cầu đổi';
  const subject = `Khách hàng ${action} báo giá ${params.quotationNo}`;
  const next = params.accepted
    ? 'Dự án sẵn sàng cho bước bàn giao.'
    : 'Dự án đã quay về giai đoạn chọn sản phẩm để Lead đổi mẫu.';
  const reasonHtml = params.reason
    ? `<p>Lý do: <em>${escapeHtml(params.reason)}</em></p>`
    : '';
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Khách hàng <strong>${escapeHtml(params.customerName)}</strong> ${action} báo giá <strong>${escapeHtml(params.quotationNo)}</strong> của dự án <strong>${escapeHtml(params.projectTitle)}</strong>.</p>
    ${reasonHtml}
    <p>${escapeHtml(next)}</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Khách hàng ${params.customerName} ${action} báo giá ${params.quotationNo} của dự án ${params.projectTitle}.`,
    ...(params.reason ? [`Lý do: ${params.reason}`] : []),
    '',
    next,
  ].join('\n');
  return { subject, html, text };
}
