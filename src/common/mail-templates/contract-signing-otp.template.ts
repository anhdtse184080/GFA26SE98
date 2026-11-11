import {
  escapeHtml,
  type MailContent,
  renderLayout,
  renderOtp,
} from './mail-layout.js';

export interface ContractSigningOtpParams {
  fullName: string;
  contractNo: string;
  otp: string;
  expiresInMinutes: number;
}

/** OTP `CONTRACT_SIGNING`, chỉ dùng được cho đúng hợp đồng này. */
export function contractSigningOtpEmail(
  params: ContractSigningOtpParams,
): MailContent {
  const subject = `Mã OTP ký hợp đồng ${params.contractNo}`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Nhập mã OTP dưới đây để ký điện tử hợp đồng <strong>${escapeHtml(params.contractNo)}</strong>:</p>
${renderOtp(params.otp)}
    <p>Mã có hiệu lực trong ${params.expiresInMinutes} phút. Nếu bạn không yêu cầu ký hợp đồng, hãy bỏ qua email này và không chia sẻ mã cho ai.</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Nhập mã OTP dưới đây để ký điện tử hợp đồng ${params.contractNo}:`,
    '',
    `Mã OTP: ${params.otp}`,
    '',
    `Mã có hiệu lực trong ${params.expiresInMinutes} phút. Nếu bạn không yêu cầu ký hợp đồng, hãy bỏ qua email này và không chia sẻ mã cho ai.`,
  ].join('\n');
  return { subject, html, text };
}
