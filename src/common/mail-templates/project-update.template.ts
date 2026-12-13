import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

export interface ProjectUpdateContent {
  /** Việc vừa xảy ra, dùng làm tiêu đề, vd `Khách hàng đã chọn concept`. */
  headline: string;
  /** Lời khách viết (lý do yêu cầu sửa…). */
  quote?: string;
  /** Việc người nhận cần làm tiếp. */
  next: string;
}

export interface ProjectUpdateParams extends ProjectUpdateContent {
  fullName: string;
  projectTitle: string;
}

/** Báo Lead / customer: dự án vừa có thay đổi và tới lượt họ làm bước tiếp theo. */
export function projectUpdateEmail(params: ProjectUpdateParams): MailContent {
  const subject = `${params.headline} – dự án ${params.projectTitle}`;
  const quoteHtml = params.quote
    ? `
    <blockquote>${escapeHtml(params.quote)}</blockquote>`
    : '';
  const html = renderLayout(
    subject,
    `    <p>Xin chào ${escapeHtml(params.fullName)},</p>
    <p>${escapeHtml(params.headline)} (dự án <strong>${escapeHtml(params.projectTitle)}</strong>).</p>${quoteHtml}
    <p>${escapeHtml(params.next)}</p>`,
  );
  const text = [
    `Xin chào ${params.fullName},`,
    '',
    `${params.headline} (dự án ${params.projectTitle}).`,
    ...(params.quote ? [params.quote] : []),
    '',
    params.next,
  ].join('\n');
  return { subject, html, text };
}
