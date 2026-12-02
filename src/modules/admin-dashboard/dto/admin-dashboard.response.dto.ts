import type { RoleCode } from '../../../common/auth/role-code.js';
import type {
  ContactInquiryStatus,
  ContactInquiryTopic,
} from '../../contact-inquiries/entities/contact-inquiry.entity.js';
import type { ProjectStatus } from '../../projects/entities/project.entity.js';
import type { UserStatus } from '../../users/entities/user.entity.js';

/** Mọi khóa role / trạng thái luôn có mặt (0 nếu không có dòng). */
export class DashboardUsersDto {
  total: number;
  byRole: Record<RoleCode, number>;
  byStatus: Record<UserStatus, number>;
  newLast30Days: number;
}

export class DashboardProjectsDto {
  total: number;
  /** Chưa COMPLETED / CANCELLED. */
  active: number;
  byStatus: Record<ProjectStatus, number>;
  createdLast30Days: number;
  completedLast30Days: number;
}

export class DashboardMonthlyRevenueDto {
  /** "YYYY-MM" theo giờ VN. @example 2026-12 */
  month: string;
  /** VND. @example 12500000.00 */
  amount: string;
}

/** Tiền: chuỗi VND 2 chữ số thập phân. Thực thu từ `payment_transactions` SUCCESS (PAYMENT − REFUND). */
export class DashboardRevenueDto {
  /** Tổng PAYMENT − tổng REFUND (giao dịch SUCCESS). */
  collected: string;
  /** Như `collected`, chỉ giao dịch có `completed_at` trong 30 ngày gần nhất. */
  collectedLast30Days: string;
  /** Đợt INVOICED + OVERDUE. */
  outstanding: string;
  overdueMilestones: number;
  activeContracts: number;
  /** Tổng `total_design_fee` hợp đồng ACTIVE. */
  activeContractValue: string;
  /** Như `collected`, theo tháng giờ VN của `completed_at`; 6 tháng gần nhất (gồm tháng hiện tại), cũ nhất trước. */
  monthly: DashboardMonthlyRevenueDto[];
}

export class DashboardQuotationsDto {
  /** SENT. */
  awaitingCustomer: number;
  /** ACCEPTED. */
  approved: number;
  /** CHANGES_REQUESTED. */
  rejected: number;
  /** Tổng `total_amount` báo giá ACCEPTED. */
  approvedValue: string;
  /** approved / (approved + rejected) × 100, 1 chữ số thập phân; `null` khi chưa có báo giá nào được trả lời. */
  approvalRatePercent: string | null;
}

/** Backend chưa có bảng đánh giá: luôn `{ count: 0, averageOverall: null, recommendPercent: null }`. */
export class DashboardReviewsDto {
  count: number;
  averageOverall: string | null;
  recommendPercent: string | null;
}

export class DashboardInquiriesDto {
  byStatus: Record<ContactInquiryStatus, number>;
  last30Days: number;
}

export class DashboardRecentProjectDto {
  id: string;
  code: string;
  title: string;
  status: ProjectStatus;
  customerName: string;
  staffName: string;
  updatedAt: string;
}

export class DashboardRecentInquiryDto {
  id: string;
  fullName: string;
  topic: ContactInquiryTopic;
  status: ContactInquiryStatus;
  createdAt: string;
}

/** `GET /admin/dashboard`. */
export class AdminDashboardResponseDto {
  generatedAt: string;
  users: DashboardUsersDto;
  projects: DashboardProjectsDto;
  revenue: DashboardRevenueDto;
  quotations: DashboardQuotationsDto;
  reviews: DashboardReviewsDto;
  inquiries: DashboardInquiriesDto;
  /** 5 dự án cập nhật gần nhất. */
  recentProjects: DashboardRecentProjectDto[];
  /** 5 yêu cầu liên hệ mới nhất. */
  recentInquiries: DashboardRecentInquiryDto[];
}
