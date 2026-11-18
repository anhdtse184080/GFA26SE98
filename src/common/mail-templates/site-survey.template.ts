import { escapeHtml, type MailContent, renderLayout } from './mail-layout.js';

/** Ngày giờ theo giờ Việt Nam để hiển thị trong email, vd `14:30 20/11/2026`. */
export function formatVnDateTime(value: Date | string): string {
  const date = new Date(new Date(value).getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} ${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
}

interface SurveyMailBase {
  fullName: string;
  projectCode: string;
  projectTitle: string;
}

function build(
  subject: string,
  greeting: string,
  paragraphs: readonly string[],
): MailContent {
  const html = renderLayout(
    subject,
    [greeting, ...paragraphs]
      .map((p) => `    <p>${escapeHtml(p)}</p>`)
      .join('\n'),
  );
  return { subject, html, text: [greeting, '', ...paragraphs].join('\n') };
}

/** Báo Lead + Staff: customer vừa đặt (hoặc đổi) lịch khảo sát. */
export function siteSurveyRequestedEmail(
  params: SurveyMailBase & {
    address: string;
    slots: readonly { startAt: string; endAt: string }[];
    customerName: string;
  },
): MailContent {
  return build(
    `Yêu cầu khảo sát hiện trạng – dự án ${params.projectCode}`,
    `Xin chào ${params.fullName},`,
    [
      `Khách hàng ${params.customerName} vừa đặt lịch khảo sát hiện trạng cho dự án ${params.projectTitle}.`,
      `Địa chỉ: ${params.address}.`,
      `Khung giờ mong muốn: ${params.slots
        .map(
          (s) =>
            `${formatVnDateTime(s.startAt)} – ${formatVnDateTime(s.endAt)}`,
        )
        .join('; ')}.`,
      'Designer chính (Lead) vui lòng đăng nhập hệ thống để chốt giờ khảo sát.',
    ],
  );
}

/** Báo customer: Lead đã chốt giờ khảo sát. */
export function siteSurveyScheduledEmail(
  params: SurveyMailBase & {
    scheduledAt: Date | string;
    endAt: Date | string;
    address: string;
    designerName: string;
  },
): MailContent {
  return build(
    `Lịch khảo sát hiện trạng – dự án ${params.projectCode}`,
    `Xin chào ${params.fullName},`,
    [
      `Designer ${params.designerName} sẽ đến khảo sát hiện trạng cho dự án ${params.projectTitle} trong khung ${formatVnDateTime(params.scheduledAt)} – ${formatVnDateTime(params.endAt)}.`,
      `Địa chỉ: ${params.address}.`,
      'Nếu cần đổi giờ, vui lòng đăng nhập hệ thống và gửi khung giờ khác.',
    ],
  );
}

/** Báo customer: Lead đã nộp kết quả khảo sát, chờ khách xác nhận. */
export function siteSurveySubmittedEmail(
  params: SurveyMailBase & { totalArea: string; floorCount: number },
): MailContent {
  return build(
    `Kết quả khảo sát hiện trạng chờ bạn xác nhận – dự án ${params.projectCode}`,
    `Xin chào ${params.fullName},`,
    [
      `Designer đã ghi nhận kết quả khảo sát cho dự án ${params.projectTitle}: ${params.floorCount} tầng, tổng diện tích ${params.totalArea} m².`,
      'Vui lòng đăng nhập hệ thống, mở dự án để xem diện tích, danh sách phòng và ảnh hiện trạng, rồi xác nhận hoặc gửi lại yêu cầu chỉnh sửa.',
    ],
  );
}

/** Báo Lead + Staff: customer xác nhận / từ chối kết quả khảo sát. */
export function siteSurveyReviewedEmail(
  params: SurveyMailBase & { confirmed: boolean; reason: string | null },
): MailContent {
  return params.confirmed
    ? build(
        `Khách hàng đã xác nhận khảo sát – dự án ${params.projectCode}`,
        `Xin chào ${params.fullName},`,
        [
          `Khách hàng đã xác nhận kết quả khảo sát hiện trạng của dự án ${params.projectTitle}. Thông tin căn hộ đã được chốt trên hệ thống.`,
          'Staff phụ trách có thể tạo hợp đồng cho dự án.',
        ],
      )
    : build(
        `Khách hàng yêu cầu chỉnh sửa kết quả khảo sát – dự án ${params.projectCode}`,
        `Xin chào ${params.fullName},`,
        [
          `Khách hàng chưa đồng ý kết quả khảo sát hiện trạng của dự án ${params.projectTitle}.`,
          `Lý do: ${params.reason ?? ''}`,
          'Designer chính (Lead) vui lòng kiểm tra, chỉnh sửa và nộp lại.',
        ],
      );
}

/** Báo các bên còn lại: lịch khảo sát bị hủy. */
export function siteSurveyCancelledEmail(
  params: SurveyMailBase & { cancelledByName: string; reason: string },
): MailContent {
  return build(
    `Lịch khảo sát hiện trạng đã hủy – dự án ${params.projectCode}`,
    `Xin chào ${params.fullName},`,
    [
      `${params.cancelledByName} đã hủy lịch khảo sát hiện trạng của dự án ${params.projectTitle}.`,
      `Lý do: ${params.reason}`,
    ],
  );
}
