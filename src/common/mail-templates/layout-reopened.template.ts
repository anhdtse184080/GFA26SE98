import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface LayoutReopenedParams {
  fullName: string;
  projectTitle: string;
  customerName: string;
  /** Nhãn bản mặt bằng khách chọn mở lại (v1, v2.1…). */
  versionLabel: string;
  reason: string;
  /** Khách mở lại khi dự án đang báo giá: báo giá hiện tại bị hủy (CHANGES_REQUESTED). */
  quotationCancelled?: boolean;
}

const QUOTATION_CANCELLED = 'Báo giá hiện tại đã bị hủy.';

/**
 * Báo Lead và Staff phụ trách: khách ở bước chọn sản phẩm / báo giá mở lại một bản mặt bằng 2D, dự án quay về bước
 * mặt bằng (các bản chọn sản phẩm bị thay; đi từ báo giá thì báo giá hiện tại bị hủy); Lead upload bản sửa để khách
 * duyệt lại.
 */
export function layoutReopenedEmail(params: LayoutReopenedParams): MailContent {
  const subject = `Khách hàng mở lại mặt bằng ${params.versionLabel} – dự án ${params.projectTitle}`;
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>Khách hàng <strong>${escapeHtml(params.customerName)}</strong> đã mở lại bản mặt bằng <strong>${escapeHtml(params.versionLabel)}</strong> của dự án <strong>${escapeHtml(params.projectTitle)}</strong> để sửa tiếp:</p>
    <blockquote>${escapeHtml(params.reason)}</blockquote>
    <p>Dự án quay về bước mặt bằng; các bản chọn sản phẩm hiện tại không còn dùng. Designer upload bản mặt bằng sửa để khách duyệt lại.</p>${
      params.quotationCancelled
        ? `
    <p><strong>${QUOTATION_CANCELLED}</strong></p>`
        : ''
    }`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `Khách hàng ${params.customerName} đã mở lại bản mặt bằng ${params.versionLabel} của dự án ${params.projectTitle} để sửa tiếp:`,
    params.reason,
    '',
    'Dự án quay về bước mặt bằng; các bản chọn sản phẩm hiện tại không còn dùng. Designer upload bản mặt bằng sửa để khách duyệt lại.',
    ...(params.quotationCancelled ? [QUOTATION_CANCELLED] : []),
  ].join('\n');
  return { subject, html, text };
}
