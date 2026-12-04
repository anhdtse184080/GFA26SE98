import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { ROLE_CODES } from '../../common/auth/role-code.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import { ContactInquiriesService } from '../contact-inquiries/contact-inquiries.service.js';
import { CONTACT_INQUIRY_STATUSES } from '../contact-inquiries/entities/contact-inquiry.entity.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import {
  PROJECT_STATUSES,
  type ProjectStatus,
} from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import { QuotationsService } from '../quotations/quotations.service.js';
import { USER_STATUSES } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import type {
  AdminDashboardResponseDto,
  DashboardMonthlyRevenueDto,
} from './dto/admin-dashboard.response.dto.js';

/** Múi giờ chia tháng doanh thu (VN không có giờ mùa hè: luôn UTC+7). */
const DASHBOARD_TIME_ZONE = 'Asia/Ho_Chi_Minh';
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Số tháng của biểu đồ doanh thu (gồm tháng hiện tại). */
const REVENUE_MONTHS = 6;
/** Cửa sổ "30 ngày gần nhất": `now - 30 ngày` đến hiện tại. */
const RECENT_WINDOW_DAYS = 30;
/** Số dòng "gần đây" (dự án, yêu cầu liên hệ). */
const RECENT_LIMIT = 5;
/** Dự án đã kết thúc, không tính là đang chạy. */
const CLOSED_PROJECT_STATUSES: readonly ProjectStatus[] = [
  'COMPLETED',
  'CANCELLED',
];

/**
 * Số liệu tổng quan cho trang dashboard Admin (`GET /admin/dashboard`). Chỉ đọc: lấy số liệu qua service của
 * module sở hữu dữ liệu, ở đây chỉ ghép lại (đủ mọi khóa, đủ 6 tháng, tỷ lệ duyệt báo giá).
 */
@Injectable()
export class AdminDashboardService {
  constructor(
    private readonly users: UsersService,
    private readonly projects: ProjectsService,
    private readonly contracts: ContractsService,
    private readonly payments: PaymentsService,
    private readonly quotations: QuotationsService,
    private readonly inquiries: ContactInquiriesService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async getStats(): Promise<AdminDashboardResponseDto> {
    const now = this.clock.now();
    const since = new Date(now.getTime() - RECENT_WINDOW_DAYS * DAY_MS);
    const months = this.recentMonthKeys(now);

    const [
      accounts,
      projectStats,
      recentProjects,
      collected,
      receivables,
      quotationStats,
      inquiryStats,
      recentInquiries,
    ] = await Promise.all([
      this.users.getAccountStats(since),
      this.projects.getProjectStats(since),
      this.projects.listRecentlyUpdated(RECENT_LIMIT),
      this.payments.getCollectedStats(
        since,
        this.monthStart(months[0]),
        DASHBOARD_TIME_ZONE,
      ),
      this.contracts.getReceivableStats(),
      this.quotations.getQuotationStats(),
      this.inquiries.getInquiryStats(since),
      this.inquiries.listLatest(RECENT_LIMIT),
    ]);

    const projectsByStatus = this.fillCounts(
      PROJECT_STATUSES,
      projectStats.byStatus,
    );
    const approved = quotationStats.byStatus.ACCEPTED ?? 0;
    const rejected = quotationStats.byStatus.CHANGES_REQUESTED ?? 0;
    const usersByStatus = this.fillCounts(USER_STATUSES, accounts.byStatus);

    return {
      generatedAt: now.toISOString(),
      users: {
        total: this.sum(Object.values(usersByStatus)),
        byRole: this.fillCounts(ROLE_CODES, accounts.byRole),
        byStatus: usersByStatus,
        newLast30Days: accounts.createdSince,
      },
      projects: {
        total: this.sum(Object.values(projectsByStatus)),
        active: this.sum(
          PROJECT_STATUSES.filter(
            (s) => !CLOSED_PROJECT_STATUSES.includes(s),
          ).map((s) => projectsByStatus[s]),
        ),
        byStatus: projectsByStatus,
        createdLast30Days: projectStats.createdSince,
        completedLast30Days: projectStats.completedSince,
      },
      revenue: {
        collected: collected.collected,
        collectedLast30Days: collected.collectedSince,
        outstanding: receivables.outstanding,
        overdueMilestones: receivables.overdueMilestones,
        activeContracts: receivables.activeContracts,
        activeContractValue: receivables.activeContractValue,
        monthly: this.fillMonths(months, collected.byMonth),
      },
      quotations: {
        awaitingCustomer: quotationStats.byStatus.SENT ?? 0,
        approved,
        rejected,
        approvedValue: quotationStats.acceptedValue,
        approvalRatePercent: this.percent(approved, approved + rejected),
      },
      // Chưa có bảng `reviews` trong code (DB_CONTEXT §4.2): tạm trả cố định theo đặc tả.
      reviews: { count: 0, averageOverall: null, recommendPercent: null },
      inquiries: {
        byStatus: this.fillCounts(
          CONTACT_INQUIRY_STATUSES,
          inquiryStats.byStatus,
        ),
        last30Days: inquiryStats.createdSince,
      },
      recentProjects: recentProjects.map((p) => ({
        id: p.id,
        code: p.code,
        title: p.title,
        status: p.status,
        customerName: p.customer?.fullName ?? '',
        staffName: p.staff?.fullName ?? '',
        updatedAt: p.updatedAt.toISOString(),
      })),
      recentInquiries: recentInquiries.map((i) => ({
        id: i.id,
        fullName: i.fullName,
        topic: i.topic,
        status: i.status,
        createdAt: i.createdAt.toISOString(),
      })),
    };
  }

  /** `REVENUE_MONTHS` tháng gần nhất theo giờ VN, cũ nhất trước, dạng "YYYY-MM"; tháng cuối là tháng hiện tại. */
  private recentMonthKeys(now: Date): string[] {
    const vn = new Date(now.getTime() + VN_OFFSET_MS);
    const keys: string[] = [];
    for (let i = REVENUE_MONTHS - 1; i >= 0; i--) {
      const d = new Date(
        Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth() - i, 1),
      );
      keys.push(
        `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`,
      );
    }
    return keys;
  }

  /** 00:00 giờ VN ngày 1 của tháng "YYYY-MM", dạng UTC. */
  private monthStart(key: string): Date {
    const [year, month] = key.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, 1) - VN_OFFSET_MS);
  }

  /** Đủ mọi tháng trong `keys`, tháng không có giao dịch → "0.00". */
  private fillMonths(
    keys: readonly string[],
    byMonth: Readonly<Record<string, string>>,
  ): DashboardMonthlyRevenueDto[] {
    return keys.map((month) => ({ month, amount: byMonth[month] ?? '0.00' }));
  }

  /** Đủ mọi khóa trong `keys` (thiếu → 0). */
  private fillCounts<K extends string>(
    keys: readonly K[],
    counts: Partial<Record<K, number>>,
  ): Record<K, number> {
    return Object.fromEntries(keys.map((k) => [k, counts[k] ?? 0])) as Record<
      K,
      number
    >;
  }

  private sum(values: readonly number[]): number {
    return values.reduce((total, n) => total + n, 0);
  }

  /** `part / whole × 100`, 1 chữ số thập phân; `whole` = 0 → `null`. */
  private percent(part: number, whole: number): string | null {
    if (whole <= 0) return null;
    return new Decimal(part).div(whole).times(100).toFixed(1);
  }
}
