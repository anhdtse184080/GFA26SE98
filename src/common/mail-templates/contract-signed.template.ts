import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface ContractSignedParams {
  fullName: string;
  contractNo: string;
  projectTitle: string;
  customerName: string;
}

/** Báo Staff phụ trách: customer đã ký, có thể kích hoạt hợp đồng. */
export function contractSignedEmail(params: ContractSignedParams): MailContent {
  const subject = `Khách hàng đã ký hợp đồng ${params.contractNo}`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Khách hàng <strong>${escapeHtml(params.customerName)}</strong> đã ký hợp đồng <strong>${escapeHtml(params.contractNo)}</strong> của dự án <strong>${escapeHtml(params.projectTitle)}</strong>.</p>
    <p>File hợp đồng đã ký đã có trong hệ thống. Bạn có thể kích hoạt hợp đồng để phát hành đợt đặt cọc.</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Khách hàng ${params.customerName} đã ký hợp đồng ${params.contractNo} của dự án ${params.projectTitle}.`,
    '',
    'File hợp đồng đã ký đã có trong hệ thống. Bạn có thể kích hoạt hợp đồng để phát hành đợt đặt cọc.',
  ].join('\n');
  return { subject, html, text };
}
