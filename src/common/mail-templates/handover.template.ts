import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface HandoverSubmittedParams {
  fullName: string;
  projectTitle: string;
  /** Số file hồ sơ (ảnh render, model 3D, tài liệu), không tính DXF. */
  assetCount: number;
  /** Hạn duyệt, đã định dạng sẵn (giờ Việt Nam). */
  reviewDeadline: string;
}

/** Báo customer: Lead đã nộp hồ sơ bàn giao, vào dự án để duyệt bản cuối hoặc yêu cầu sửa hồ sơ. */
export function handoverSubmittedEmail(
  params: HandoverSubmittedParams,
): MailContent {
  const subject = `Hồ sơ bàn giao dự án ${params.projectTitle} đã sẵn sàng`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Designer đã nộp hồ sơ bàn giao của dự án <strong>${escapeHtml(params.projectTitle)}</strong> (${params.assetCount} file kèm bản vẽ DXF).</p>
    <p>Vui lòng đăng nhập hệ thống, xem hồ sơ và duyệt bản cuối hoặc yêu cầu sửa trước ${escapeHtml(params.reviewDeadline)}.</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Designer đã nộp hồ sơ bàn giao của dự án ${params.projectTitle} (${params.assetCount} file kèm bản vẽ DXF).`,
    '',
    `Vui lòng đăng nhập hệ thống, xem hồ sơ và duyệt bản cuối hoặc yêu cầu sửa trước ${params.reviewDeadline}.`,
  ].join('\n');
  return { subject, html, text };
}

export interface HandoverChangesRequestedParams {
  fullName: string;
  projectTitle: string;
  customerName: string;
  reason: string;
}

/** Báo Lead: khách yêu cầu sửa hồ sơ bàn giao (thêm / bỏ file rồi nộp lại). */
export function handoverChangesRequestedEmail(
  params: HandoverChangesRequestedParams,
): MailContent {
  const subject = `Khách hàng yêu cầu sửa hồ sơ bàn giao – dự án ${params.projectTitle}`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Khách hàng <strong>${escapeHtml(params.customerName)}</strong> yêu cầu sửa hồ sơ bàn giao của dự án <strong>${escapeHtml(params.projectTitle)}</strong>:</p>
    <blockquote>${escapeHtml(params.reason)}</blockquote>
    <p>Vui lòng thêm hoặc bỏ file trong hồ sơ rồi nộp lại.</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Khách hàng ${params.customerName} yêu cầu sửa hồ sơ bàn giao của dự án ${params.projectTitle}:`,
    params.reason,
    '',
    'Vui lòng thêm hoặc bỏ file trong hồ sơ rồi nộp lại.',
  ].join('\n');
  return { subject, html, text };
}
