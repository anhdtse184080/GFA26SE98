import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface ContractSignedParams {
  fullName: string;
  contractNo: string;
  projectTitle: string;
  customerName: string;
}

/** Báo Staff phụ trách: customer đã ký, hợp đồng tự kích hoạt và đã phát hành đợt đặt cọc. */
export function contractSignedEmail(params: ContractSignedParams): MailContent {
  const subject = `Khách hàng đã ký hợp đồng ${params.contractNo}`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Khách hàng <strong>${escapeHtml(params.customerName)}</strong> đã ký hợp đồng <strong>${escapeHtml(params.contractNo)}</strong> của dự án <strong>${escapeHtml(params.projectTitle)}</strong>.</p>
    <p>File hợp đồng đã ký đã có trong hệ thống. Hợp đồng đã tự kích hoạt và hệ thống đã gửi yêu cầu thanh toán đợt đặt cọc cho khách hàng.</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Khách hàng ${params.customerName} đã ký hợp đồng ${params.contractNo} của dự án ${params.projectTitle}.`,
    '',
    'File hợp đồng đã ký đã có trong hệ thống. Hợp đồng đã tự kích hoạt và hệ thống đã gửi yêu cầu thanh toán đợt đặt cọc cho khách hàng.',
  ].join('\n');
  return { subject, html, text };
}

export interface ContractSignedCustomerParams {
  fullName: string;
  contractNo: string;
  projectTitle: string;
  /** SHA-256 (hex) của PDF đã ký. */
  signedFileHash: string;
}

/** Xác nhận với customer: đã ký xong, kèm SHA-256 file đã ký để mỗi bên có một bản đối chiếu ngoài hệ thống. */
export function contractSignedCustomerEmail(
  params: ContractSignedCustomerParams,
): MailContent {
  const subject = `Bạn đã ký hợp đồng ${params.contractNo}`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Bạn đã ký hợp đồng <strong>${escapeHtml(params.contractNo)}</strong> của dự án <strong>${escapeHtml(params.projectTitle)}</strong>. Bản đã ký có thể xem và tải trong trang hợp đồng của dự án.</p>
    <p>Mã SHA-256 của file đã ký:<br /><code style="word-break:break-all">${escapeHtml(params.signedFileHash)}</code></p>
    <p>Nếu bạn không thực hiện việc này, hãy liên hệ ngay nhân viên phụ trách dự án.</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Bạn đã ký hợp đồng ${params.contractNo} của dự án ${params.projectTitle}. Bản đã ký có thể xem và tải trong trang hợp đồng của dự án.`,
    '',
    `Mã SHA-256 của file đã ký: ${params.signedFileHash}`,
    '',
    'Nếu bạn không thực hiện việc này, hãy liên hệ ngay nhân viên phụ trách dự án.',
  ].join('\n');
  return { subject, html, text };
}
