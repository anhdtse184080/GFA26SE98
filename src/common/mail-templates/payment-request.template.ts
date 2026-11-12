import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface PaymentRequestParams {
  fullName: string;
  contractNo: string;
  projectTitle: string;
  milestoneName: string;
  /** Đã định dạng sẵn, vd `2.000.000 ₫`. */
  amount: string;
}

/** Báo customer: đợt thanh toán đã phát hành (vd đặt cọc sau khi ký hợp đồng), thanh toán trong dự án. */
export function paymentRequestEmail(params: PaymentRequestParams): MailContent {
  const subject = `Yêu cầu thanh toán: ${params.milestoneName} – hợp đồng ${params.contractNo}`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Hợp đồng <strong>${escapeHtml(params.contractNo)}</strong> của dự án <strong>${escapeHtml(params.projectTitle)}</strong> đã phát hành đợt thanh toán <strong>${escapeHtml(params.milestoneName)}</strong> với số tiền <strong>${escapeHtml(params.amount)}</strong>.</p>
    <p>Vui lòng đăng nhập hệ thống, mở dự án và thanh toán bằng mã QR (PayOS).</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Hợp đồng ${params.contractNo} của dự án ${params.projectTitle} đã phát hành đợt thanh toán ${params.milestoneName} với số tiền ${params.amount}.`,
    '',
    'Vui lòng đăng nhập hệ thống, mở dự án và thanh toán bằng mã QR (PayOS).',
  ].join('\n');
  return { subject, html, text };
}
