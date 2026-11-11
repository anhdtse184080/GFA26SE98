import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface ContractSigningRequestParams {
  fullName: string;
  contractNo: string;
  projectTitle: string;
}

/** Báo customer có hợp đồng chờ ký (Staff vừa gửi ký). */
export function contractSigningRequestEmail(
  params: ContractSigningRequestParams,
): MailContent {
  const subject = `Hợp đồng ${params.contractNo} đang chờ bạn ký`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Hợp đồng <strong>${escapeHtml(params.contractNo)}</strong> của dự án <strong>${escapeHtml(params.projectTitle)}</strong> đã được đại diện công ty ký và gửi cho bạn.</p>
    <p>Vui lòng đăng nhập hệ thống, mở dự án để xem hợp đồng, rồi yêu cầu mã OTP và ký điện tử.</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Hợp đồng ${params.contractNo} của dự án ${params.projectTitle} đã được đại diện công ty ký và gửi cho bạn.`,
    '',
    'Vui lòng đăng nhập hệ thống, mở dự án để xem hợp đồng, rồi yêu cầu mã OTP và ký điện tử.',
  ].join('\n');
  return { subject, html, text };
}
