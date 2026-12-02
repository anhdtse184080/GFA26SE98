import { describe, expect, it } from 'vitest';
import { AdminDashboardService } from '../../src/modules/admin-dashboard/admin-dashboard.service.js';
import type { ContactInquiriesService } from '../../src/modules/contact-inquiries/contact-inquiries.service.js';
import type { ContractsService } from '../../src/modules/contracts/contracts.service.js';
import { ContractsService as ContractsServiceClass } from '../../src/modules/contracts/contracts.service.js';
import type { PaymentsService } from '../../src/modules/payments/payments.service.js';
import { PaymentsService as PaymentsServiceClass } from '../../src/modules/payments/payments.service.js';
import type { ProjectsService } from '../../src/modules/projects/projects.service.js';
import type { QuotationsService } from '../../src/modules/quotations/quotations.service.js';
import type { UsersService } from '../../src/modules/users/users.service.js';

type Calls = Record<string, unknown[]>;

/** Service giả: trả số liệu cho sẵn, ghi lại tham số được gọi. */
function makeDashboard(
  now: string,
  data: {
    accounts?: Awaited<ReturnType<UsersService['getAccountStats']>>;
    projects?: Awaited<ReturnType<ProjectsService['getProjectStats']>>;
    recentProjects?: unknown[];
    collected?: Awaited<ReturnType<PaymentsService['getCollectedStats']>>;
    receivables?: Awaited<ReturnType<ContractsService['getReceivableStats']>>;
    quotations?: Awaited<ReturnType<QuotationsService['getQuotationStats']>>;
    inquiries?: Awaited<ReturnType<ContactInquiriesService['getInquiryStats']>>;
    recentInquiries?: unknown[];
  } = {},
) {
  const calls: Calls = {};
  const record =
    <T>(name: string, value: T) =>
    (...args: unknown[]) => {
      calls[name] = args;
      return Promise.resolve(value);
    };
  const service = new AdminDashboardService(
    {
      getAccountStats: record(
        'accounts',
        data.accounts ?? { byRole: {}, byStatus: {}, createdSince: 0 },
      ),
    } as unknown as UsersService,
    {
      getProjectStats: record(
        'projects',
        data.projects ?? { byStatus: {}, createdSince: 0, completedSince: 0 },
      ),
      listRecentlyUpdated: record('recentProjects', data.recentProjects ?? []),
    } as unknown as ProjectsService,
    {
      getReceivableStats: record(
        'receivables',
        data.receivables ?? {
          activeContracts: 0,
          activeContractValue: '0.00',
          outstanding: '0.00',
          overdueMilestones: 0,
        },
      ),
    } as unknown as ContractsService,
    {
      getCollectedStats: record(
        'collected',
        data.collected ?? {
          collected: '0.00',
          collectedSince: '0.00',
          byMonth: {},
        },
      ),
    } as unknown as PaymentsService,
    {
      getQuotationStats: record(
        'quotations',
        data.quotations ?? { byStatus: {}, acceptedValue: '0.00' },
      ),
    } as unknown as QuotationsService,
    {
      getInquiryStats: record(
        'inquiries',
        data.inquiries ?? { byStatus: {}, createdSince: 0 },
      ),
      listLatest: record('recentInquiries', data.recentInquiries ?? []),
    } as unknown as ContactInquiriesService,
    { now: () => new Date(now) },
  );
  return { service, calls };
}

describe('AdminDashboardService.getStats', () => {
  it('không có dữ liệu: đủ mọi khóa, tiền "0.00", đủ 6 tháng, tỷ lệ null', async () => {
    const { service } = makeDashboard('2026-12-03T10:00:00Z');
    const d = await service.getStats();

    expect(d.generatedAt).toBe('2026-12-03T10:00:00.000Z');
    expect(d.users).toEqual({
      total: 0,
      byRole: { ADMIN: 0, STAFF: 0, DESIGNER: 0, CUSTOMER: 0, SUPPLIER: 0 },
      byStatus: { INVITED: 0, ACTIVE: 0, INACTIVE: 0, LOCKED: 0 },
      newLast30Days: 0,
    });
    expect(d.projects.byStatus).toEqual({
      DRAFT: 0,
      CONTRACT_PENDING: 0,
      REQUIREMENT_ANALYSIS: 0,
      IN_DESIGN: 0,
      PRODUCT_SELECTION: 0,
      QUOTING: 0,
      COMPLETED: 0,
      CANCELLED: 0,
    });
    expect(d.revenue.monthly).toEqual([
      { month: '2026-07', amount: '0.00' },
      { month: '2026-08', amount: '0.00' },
      { month: '2026-09', amount: '0.00' },
      { month: '2026-10', amount: '0.00' },
      { month: '2026-11', amount: '0.00' },
      { month: '2026-12', amount: '0.00' },
    ]);
    expect(d.quotations).toEqual({
      awaitingCustomer: 0,
      approved: 0,
      rejected: 0,
      approvedValue: '0.00',
      approvalRatePercent: null,
    });
    expect(d.reviews).toEqual({
      count: 0,
      averageOverall: null,
      recommendPercent: null,
    });
    expect(d.inquiries).toEqual({
      byStatus: { NEW: 0, IN_PROGRESS: 0, RESOLVED: 0, SPAM: 0 },
      last30Days: 0,
    });
  });

  it('cửa sổ 30 ngày, tháng đầu tính theo giờ VN, múi giờ truyền cho payments', async () => {
    const { service, calls } = makeDashboard('2026-12-03T10:00:00Z');
    await service.getStats();

    const since = '2026-11-03T10:00:00.000Z';
    expect((calls.accounts[0] as Date).toISOString()).toBe(since);
    expect((calls.projects[0] as Date).toISOString()).toBe(since);
    expect((calls.inquiries[0] as Date).toISOString()).toBe(since);
    expect((calls.collected[0] as Date).toISOString()).toBe(since);
    // 00:00 01/07/2026 giờ VN.
    expect((calls.collected[1] as Date).toISOString()).toBe(
      '2026-06-30T17:00:00.000Z',
    );
    expect(calls.collected[2]).toBe('Asia/Ho_Chi_Minh');
    expect(calls.recentProjects).toEqual([5]);
    expect(calls.recentInquiries).toEqual([5]);
  });

  it('6 tháng vắt qua năm; 30/11 18:00 UTC đã là tháng 12 ở VN', async () => {
    const jan = await makeDashboard('2026-02-15T00:00:00Z').service.getStats();
    expect(jan.revenue.monthly.map((m) => m.month)).toEqual([
      '2025-09',
      '2025-10',
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
    const edge = await makeDashboard('2026-11-30T18:00:00Z').service.getStats();
    expect(edge.revenue.monthly.at(-1)?.month).toBe('2026-12');
  });

  it('ghép số liệu: tổng, dự án đang chạy, tỷ lệ duyệt, tháng thiếu = 0.00', async () => {
    const { service } = makeDashboard('2026-12-03T10:00:00Z', {
      accounts: {
        byRole: { CUSTOMER: 7, ADMIN: 1 },
        byStatus: { ACTIVE: 6, INVITED: 2 },
        createdSince: 3,
      },
      projects: {
        byStatus: { DRAFT: 2, IN_DESIGN: 3, COMPLETED: 4, CANCELLED: 1 },
        createdSince: 2,
        completedSince: 1,
      },
      collected: {
        collected: '45000000.00',
        collectedSince: '15000000.00',
        byMonth: { '2026-10': '-500000.00', '2026-11': '15000000.00' },
      },
      receivables: {
        activeContracts: 3,
        activeContractValue: '60000000.00',
        outstanding: '8000000.50',
        overdueMilestones: 2,
      },
      quotations: {
        byStatus: { SENT: 2, ACCEPTED: 3, CHANGES_REQUESTED: 1, DRAFT: 5 },
        acceptedValue: '120000000.00',
      },
      inquiries: { byStatus: { NEW: 4 }, createdSince: 4 },
    });
    const d = await service.getStats();

    expect(d.users.total).toBe(8);
    expect(d.users.byRole).toEqual({
      ADMIN: 1,
      STAFF: 0,
      DESIGNER: 0,
      CUSTOMER: 7,
      SUPPLIER: 0,
    });
    expect(d.projects.total).toBe(10);
    expect(d.projects.active).toBe(5); // DRAFT + IN_DESIGN
    expect(d.revenue).toEqual({
      collected: '45000000.00',
      collectedLast30Days: '15000000.00',
      outstanding: '8000000.50',
      overdueMilestones: 2,
      activeContracts: 3,
      activeContractValue: '60000000.00',
      monthly: [
        { month: '2026-07', amount: '0.00' },
        { month: '2026-08', amount: '0.00' },
        { month: '2026-09', amount: '0.00' },
        { month: '2026-10', amount: '-500000.00' },
        { month: '2026-11', amount: '15000000.00' },
        { month: '2026-12', amount: '0.00' },
      ],
    });
    expect(d.quotations).toEqual({
      awaitingCustomer: 2,
      approved: 3,
      rejected: 1,
      approvedValue: '120000000.00',
      approvalRatePercent: '75.0',
    });
    expect(d.inquiries.byStatus).toEqual({
      NEW: 4,
      IN_PROGRESS: 0,
      RESOLVED: 0,
      SPAM: 0,
    });
  });

  it('tỷ lệ duyệt làm tròn 1 chữ số; chỉ bị yêu cầu đổi → "0.0"', async () => {
    const third = await makeDashboard('2026-12-03T10:00:00Z', {
      quotations: {
        byStatus: { ACCEPTED: 1, CHANGES_REQUESTED: 2 },
        acceptedValue: '0.00',
      },
    }).service.getStats();
    expect(third.quotations.approvalRatePercent).toBe('33.3');
    const none = await makeDashboard('2026-12-03T10:00:00Z', {
      quotations: { byStatus: { CHANGES_REQUESTED: 2 }, acceptedValue: '0.00' },
    }).service.getStats();
    expect(none.quotations.approvalRatePercent).toBe('0.0');
  });

  it('map dự án / yêu cầu gần đây sang đúng trường', async () => {
    const { service } = makeDashboard('2026-12-03T10:00:00Z', {
      recentProjects: [
        {
          id: 'p1',
          code: 'PRJ-261201-ABCD',
          title: 'Căn hộ 2PN',
          status: 'IN_DESIGN',
          customer: { fullName: 'Nguyễn Văn A' },
          staff: { fullName: 'Trần Thị B' },
          updatedAt: new Date('2026-12-01T10:20:00Z'),
          budgetMin: '1',
        },
      ],
      recentInquiries: [
        {
          id: 'i1',
          fullName: 'Lê Văn C',
          email: 'c@example.com',
          topic: 'NEW_PROJECT',
          status: 'NEW',
          createdAt: new Date('2026-12-01T09:00:00Z'),
        },
      ],
    });
    const d = await service.getStats();
    expect(d.recentProjects).toEqual([
      {
        id: 'p1',
        code: 'PRJ-261201-ABCD',
        title: 'Căn hộ 2PN',
        status: 'IN_DESIGN',
        customerName: 'Nguyễn Văn A',
        staffName: 'Trần Thị B',
        updatedAt: '2026-12-01T10:20:00.000Z',
      },
    ]);
    expect(d.recentInquiries).toEqual([
      {
        id: 'i1',
        fullName: 'Lê Văn C',
        topic: 'NEW_PROJECT',
        status: 'NEW',
        createdAt: '2026-12-01T09:00:00.000Z',
      },
    ]);
  });
});

describe('PaymentsService.getCollectedStats', () => {
  /** Chỉ dùng repository, nên dựng service không qua constructor. */
  function withRepository(repo: object): PaymentsService {
    return Object.assign(Object.create(PaymentsServiceClass.prototype), {
      payments: repo,
    }) as PaymentsService;
  }

  it('thực thu = PAYMENT − REFUND, theo tháng cũng trừ REFUND', async () => {
    const service = withRepository({
      sumSuccessfulByType: (since?: Date) =>
        Promise.resolve(
          since
            ? { PAYMENT: '3000000.00' }
            : { PAYMENT: '10000000.00', REFUND: '2500000.50' },
        ),
      sumSuccessfulByMonthAndType: () =>
        Promise.resolve([
          { month: '2026-11', type: 'PAYMENT', total: '7000000.00' },
          { month: '2026-11', type: 'REFUND', total: '2500000.50' },
          { month: '2026-12', type: 'PAYMENT', total: '3000000' },
        ]),
    });
    const stats = await service.getCollectedStats(
      new Date(),
      new Date(),
      'Asia/Ho_Chi_Minh',
    );
    expect(stats).toEqual({
      collected: '7499999.50',
      collectedSince: '3000000.00',
      byMonth: { '2026-11': '4499999.50', '2026-12': '3000000.00' },
    });
  });

  it('không có giao dịch → "0.00"', async () => {
    const service = withRepository({
      sumSuccessfulByType: () => Promise.resolve({}),
      sumSuccessfulByMonthAndType: () => Promise.resolve([]),
    });
    expect(
      await service.getCollectedStats(new Date(), new Date(), 'UTC'),
    ).toEqual({ collected: '0.00', collectedSince: '0.00', byMonth: {} });
  });
});

describe('ContractsService.getReceivableStats', () => {
  it('còn phải thu = INVOICED + OVERDUE; hợp đồng ACTIVE', async () => {
    const service = Object.assign(
      Object.create(ContractsServiceClass.prototype),
      {
        contracts: {
          sumDesignFeeByStatus: () =>
            Promise.resolve({
              ACTIVE: { count: 2, total: '50000000' },
              DRAFT: { count: 1, total: '9' },
            }),
          sumMilestoneAmountByStatus: () =>
            Promise.resolve({
              INVOICED: { count: 1, total: '5000000.25' },
              OVERDUE: { count: 2, total: '3000000.25' },
              PAID: { count: 4, total: '99' },
            }),
        },
      },
    ) as ContractsService;
    expect(await service.getReceivableStats()).toEqual({
      activeContracts: 2,
      activeContractValue: '50000000.00',
      outstanding: '8000000.50',
      overdueMilestones: 2,
    });
  });
});
