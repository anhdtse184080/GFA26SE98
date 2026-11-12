import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface PaymentReceivedParams {
  fullName: string;
  contractNo: string;
  projectTitle: string;
  milestoneName: string;
  /** Đã định dạng sẵn, vd `2.000.000 ₫`. */
  amount: string;
}

/** Báo Staff phụ trách: khách đã thanh toán một đợt. */
export function paymentReceivedEmail(
  params: PaymentReceivedParams,
): MailContent {
  const subject = `Đã nhận thanh toán: ${params.milestoneName} – hợp đồng ${params.contractNo}`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Khách hàng đã thanh toán đợt <strong>${escapeHtml(params.milestoneName)}</strong> (<strong>${escapeHtml(params.amount)}</strong>) của hợp đồng <strong>${escapeHtml(params.contractNo)}</strong>, dự án <strong>${escapeHtml(params.projectTitle)}</strong>.</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Khách hàng đã thanh toán đợt ${params.milestoneName} (${params.amount}) của hợp đồng ${params.contractNo}, dự án ${params.projectTitle}.`,
  ].join('\n');
  return { subject, html, text };
}
