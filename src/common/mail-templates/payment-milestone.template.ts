import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface StageReviewParams {
  fullName: string;
  projectTitle: string;
  /** Tên giai đoạn để hiển thị, vd `mặt bằng 2D`. */
  stageLabel: string;
  versionTitle: string;
  milestoneName: string;
  /** Hạn duyệt, đã định dạng sẵn (giờ Việt Nam). */
  reviewDeadline: string;
}

/** Báo customer: designer nộp bản mới của giai đoạn, duyệt hoặc yêu cầu sửa trước hạn (quá hạn hệ thống tự duyệt). */
export function stageReviewEmail(params: StageReviewParams): MailContent {
  const subject = `Bản thiết kế ${params.stageLabel} mới chờ bạn duyệt – dự án ${params.projectTitle}`;
  const autoApproval = `Nếu đến hạn bạn chưa duyệt và chưa yêu cầu sửa, hệ thống sẽ tự duyệt bản này và phát hành đợt thanh toán ${params.milestoneName}.`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Designer đã nộp bản <strong>${escapeHtml(params.versionTitle)}</strong> (${escapeHtml(params.stageLabel)}) của dự án <strong>${escapeHtml(params.projectTitle)}</strong>.</p>
    <p>Vui lòng đăng nhập hệ thống, xem bản thiết kế và duyệt hoặc yêu cầu sửa trước <strong>${escapeHtml(params.reviewDeadline)}</strong>.</p>
    <p>${escapeHtml(autoApproval)}</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Designer đã nộp bản ${params.versionTitle} (${params.stageLabel}) của dự án ${params.projectTitle}.`,
    '',
    `Vui lòng đăng nhập hệ thống, xem bản thiết kế và duyệt hoặc yêu cầu sửa trước ${params.reviewDeadline}.`,
    autoApproval,
  ].join('\n');
  return { subject, html, text };
}

export interface PaymentOverdueParams {
  fullName: string;
  contractNo: string;
  projectTitle: string;
  milestoneName: string;
  /** Đã định dạng sẵn, vd `2.000.000 ₫`. */
  amount: string;
  /** Hạn thanh toán đã qua, `dd/MM/yyyy`. */
  dueDate: string;
  /** Có giá trị khi gửi cho Staff phụ trách (tên khách hàng). */
  customerName?: string;
}

/** Báo customer (hoặc Staff phụ trách, khi có `customerName`): đợt thanh toán đã quá hạn. */
export function paymentOverdueEmail(params: PaymentOverdueParams): MailContent {
  const subject = `Đợt thanh toán quá hạn: ${params.milestoneName} – hợp đồng ${params.contractNo}`;
  const forStaff = params.customerName !== undefined;
  const body = forStaff
    ? `Khách hàng ${params.customerName} chưa thanh toán đợt ${params.milestoneName} (${params.amount}) của dự án ${params.projectTitle}, hạn thanh toán ${params.dueDate} đã qua.`
    : `Đợt thanh toán ${params.milestoneName} (${params.amount}) của dự án ${params.projectTitle} đã quá hạn thanh toán ${params.dueDate}.`;
  const action = forStaff
    ? 'Vui lòng liên hệ khách hàng để nhắc thanh toán.'
    : 'Vui lòng đăng nhập hệ thống, mở dự án và thanh toán bằng mã QR (PayOS).';
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>${escapeHtml(body)}</p>
    <p>${escapeHtml(action)}</p>`,
  );
  const text = [`Xin chào ${params.fullName},`, '', body, '', action].join(
    '\n',
  );
  return { subject, html, text };
}

export interface AutoApprovalBlockedParams {
  fullName: string;
  projectTitle: string;
  stageLabel: string;
  /** Lý do không tự duyệt được (thông báo lỗi nghiệp vụ). */
  reason: string;
}

/** Báo Staff phụ trách: hết hạn duyệt nhưng hệ thống không tự duyệt được, đã bỏ hạn duyệt. */
export function autoApprovalBlockedEmail(
  params: AutoApprovalBlockedParams,
): MailContent {
  const subject = `Không tự duyệt được bản ${params.stageLabel} – dự án ${params.projectTitle}`;
  const body = `Bản ${params.stageLabel} của dự án ${params.projectTitle} đã hết hạn duyệt nhưng hệ thống không tự duyệt được: ${params.reason}`;
  const action =
    'Hạn duyệt đã được bỏ. Vui lòng trao đổi với designer và khách hàng để xử lý.';
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>${escapeHtml(body)}</p>
    <p>${escapeHtml(action)}</p>`,
  );
  const text = [`Xin chào ${params.fullName},`, '', body, '', action].join(
    '\n',
  );
  return { subject, html, text };
}
