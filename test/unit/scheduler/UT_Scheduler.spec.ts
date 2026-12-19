import { EventEmitter2 } from '@nestjs/event-emitter';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import { VideoCall } from '../../../src/modules/chat/entities/video-call.entity.js';
import { VideoCallsRepository } from '../../../src/modules/chat/video-calls.repository.js';
import { VideoCallsService } from '../../../src/modules/chat/video-calls.service.js';
import type { PaymentMilestone } from '../../../src/modules/contracts/entities/payment-milestone.entity.js';
import { CommentsRepository } from '../../../src/modules/designs/comments.repository.js';
import { DesignCommentsService } from '../../../src/modules/designs/design-comments.service.js';
import { DesignConceptsService } from '../../../src/modules/designs/design-concepts.service.js';
import { DesignQuantitiesService } from '../../../src/modules/designs/design-quantities.service.js';
import { DesignProductsService } from '../../../src/modules/designs/design-products.service.js';
import { DesignRoomUploadsService } from '../../../src/modules/designs/design-room-uploads.service.js';
import { DesignRoomsService } from '../../../src/modules/designs/design-rooms.service.js';
import { DesignVersionsRepository } from '../../../src/modules/designs/design-versions.repository.js';
import { DesignsService } from '../../../src/modules/designs/designs.service.js';
import { ProductsService } from '../../../src/modules/products/products.service.js';
import { HandoverService } from '../../../src/modules/quotations/handover.service.js';
import { SchedulerService } from '../../../src/modules/scheduler/scheduler.service.js';
import {
  build,
  fakeConfig,
  makeDesignVersion,
  mockOf,
  uuid,
} from '../../helpers/index.js';
import { createContractsHarness } from '../contracts/contracts-harness.js';

/**
 * SchedulerService thật; ContractsService + DesignProductsService (phần duyệt) + VideoCallsService thật trên repo trong
 * bộ nhớ. Job dùng `new Date()` nên giờ hệ thống được giả bằng `vi.setSystemTime` (khớp FakeClock).
 * Bộ lọc của repository giả lặp đúng điều kiện SQL: `review_deadline < now`, `due_date < today`, `created_at < now − 45 s`.
 */
async function setup() {
  const c = createContractsHarness({ projectStatus: 'PRODUCT_SELECTION' });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(c.clock.now());
  const contract = await c.addContract({
    status: 'ACTIVE',
    esignStatus: 'AWAITING_CUSTOMER',
  });
  contract.esignStatus = 'SIGNED';
  const ms = (stage: PaymentMilestone['stageType']) =>
    contract.milestones!.find((m) => m.stageType === stage)!;
  ms('DEPOSIT').status = 'PAID';

  c.repo.findPendingPastReviewDeadline.mockImplementation((now) =>
    Promise.resolve(
      contract
        .milestones!.filter(
          (m) =>
            m.status === 'PENDING' &&
            m.stageType !== 'DEPOSIT' &&
            m.reviewDeadline !== null &&
            m.reviewDeadline < now,
        )
        .map((m) => Object.assign(m, { contract })),
    ),
  );
  c.repo.findInvoicedPastDueDate.mockImplementation((today) =>
    Promise.resolve(
      contract
        .milestones!.filter(
          (m) =>
            m.status === 'INVOICED' && m.dueDate !== null && m.dueDate < today,
        )
        .map((m) => Object.assign(m, { contract })),
    ),
  );
  const byId = (id: string) =>
    contract.milestones!.find((m) => m.id === id) ?? null;
  c.repo.findMilestoneByIdForUpdate.mockImplementation((id) =>
    Promise.resolve(byId(id)),
  );
  c.repo.findMilestoneByStageForUpdate.mockImplementation((_cid, stage) =>
    Promise.resolve(ms(stage)),
  );

  // Bản RENDER_3D đang chờ khách duyệt.
  const version = makeDesignVersion({
    projectId: c.project.id,
    versionType: 'RENDER_3D',
    status: 'SUBMITTED',
    submittedAt: c.clock.now(),
  });
  const versions = mockOf(DesignVersionsRepository);
  versions.findByStageForUpdate.mockImplementation(() =>
    Promise.resolve([version]),
  );
  versions.findElements.mockResolvedValue([]);
  const comments = mockOf(CommentsRepository);
  comments.countOpenRootsInScope.mockResolvedValue(0);
  const designProducts = new DesignProductsService(
    versions,
    comments,
    mockOf(DesignsService),
    mockOf(DesignCommentsService),
    mockOf(DesignConceptsService),
    mockOf(DesignRoomsService),
    mockOf(DesignRoomUploadsService),
    c.projects,
    mockOf(ProductsService),
    c.contracts,
    mockOf(DesignQuantitiesService),
    c.uow,
    new EventEmitter2(),
    c.clock,
  );

  const calls = new Map<string, VideoCall>();
  const callsRepo = mockOf(VideoCallsRepository);
  callsRepo.findRingingIdsCreatedBefore.mockImplementation((before) =>
    Promise.resolve(
      [...calls.values()]
        .filter((k) => k.status === 'RINGING' && k.createdAt < before)
        .map((k) => k.id),
    ),
  );
  callsRepo.findByIdForUpdate.mockImplementation((id) =>
    Promise.resolve(calls.get(id) ?? null),
  );
  callsRepo.save.mockImplementation((k) => Promise.resolve(k));
  const chat = mockOf(ChatService);
  chat.appendSystemMessage.mockResolvedValue({ id: uuid() } as never);
  const videoCalls = new VideoCallsService(
    callsRepo,
    chat,
    c.uow,
    new EventEmitter2(),
    c.clock,
    fakeConfig(),
  );

  const scheduler = new SchedulerService(
    c.contracts,
    designProducts,
    mockOf(HandoverService),
    videoCalls,
  );
  const ringing = (ageMs: number) => {
    const call = build(VideoCall, {
      id: uuid(),
      conversationId: uuid(),
      callerId: c.customer.id,
      calleeId: c.lead.id,
      status: 'RINGING',
      answeredAt: null,
      endedAt: null,
      createdAt: new Date(c.clock.now().getTime() - ageMs),
    });
    calls.set(call.id, call);
    return call;
  };
  return { c, scheduler, contract, ms, version, chat, ringing };
}

describe('UT_Scheduler', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('UT_Scheduler UTCID01 - version SUBMITTED, hạn duyệt đã qua, không có yêu cầu sửa → giai đoạn APPROVED, auto_approved = true; đợt INVOICED', async () => {
    const { c, scheduler, ms, version } = await setup();
    const render = ms('RENDER_3D');
    render.reviewDeadline = new Date(c.clock.now().getTime() - 60_000);

    await scheduler.autoApproveStages();

    expect(version.status).toBe('APPROVED');
    expect(render).toMatchObject({
      status: 'INVOICED',
      autoApproved: true,
      approvedVersionId: version.id,
      approvedAt: c.clock.now(),
      dueDate: '2026-12-08',
    });
    expect(c.project.status).toBe('QUOTING');
    expect(c.mailer.sentTo(c.customer.email)).toHaveLength(1);
  });

  it('UT_Scheduler UTCID02 - hạn duyệt = now (chưa qua) → không đổi gì', async () => {
    const { c, scheduler, ms, version } = await setup();
    const render = ms('RENDER_3D');
    render.reviewDeadline = c.clock.now();

    await scheduler.autoApproveStages();

    expect(c.repo.findPendingPastReviewDeadline).toHaveBeenCalledWith(
      c.clock.now(),
    );
    expect(version.status).toBe('SUBMITTED');
    expect(render.status).toBe('PENDING');
    expect(render.autoApproved).toBe(false);
  });

  it('UT_Scheduler UTCID03 - có yêu cầu sửa đang mở → không tự duyệt', async () => {
    const { c, scheduler, ms, version } = await setup();
    const render = ms('RENDER_3D');
    render.reviewDeadline = new Date(c.clock.now().getTime() - 60_000);
    // Khách đã yêu cầu sửa: bản hiện tại không còn SUBMITTED.
    version.status = 'REVISION_REQUESTED';

    await scheduler.autoApproveStages();

    expect(render.status).toBe('PENDING');
    expect(render.autoApproved).toBe(false);
    expect(version.status).toBe('REVISION_REQUESTED');
    // Job bỏ hạn duyệt để không thử lại mãi và báo Staff.
    expect(render.reviewDeadline).toBeNull();
    expect(c.mailer.sentTo(c.staff.email)).toHaveLength(1);
  });

  it('UT_Scheduler UTCID04 - đợt INVOICED, quá hạn trả → OVERDUE', async () => {
    const { c, scheduler, ms } = await setup();
    const layout = ms('LAYOUT_2D');
    Object.assign(layout, { status: 'INVOICED', dueDate: '2026-11-30' });
    const notYet = ms('FINAL_PACKAGE');
    Object.assign(notYet, { status: 'INVOICED', dueDate: '2026-12-01' }); // hôm nay: chưa quá hạn

    await scheduler.markOverdueMilestones();

    expect(layout.status).toBe('OVERDUE');
    expect(notYet.status).toBe('INVOICED');
    expect(c.repo.saveMilestoneStatus).toHaveBeenCalledTimes(1);
    expect(c.mailer.sentTo(c.customer.email)).toHaveLength(1);
    expect(c.mailer.sentTo(c.staff.email)).toHaveLength(1);
  });

  it('UT_Scheduler UTCID05 - cuộc gọi video đổ chuông > 45 giây → MISSED', async () => {
    const { c, scheduler, ringing, chat } = await setup();
    const old = ringing(46_000);
    const fresh = ringing(45_000); // đúng 45 s: chưa quá

    await scheduler.expireRingingVideoCalls();

    expect(old.status).toBe('MISSED');
    expect(old.endedAt).toEqual(c.clock.now());
    expect(fresh.status).toBe('RINGING');
    expect(chat.appendSystemMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        videoCallId: old.id,
        content: 'Cuộc gọi video nhỡ',
      }),
    );
  });
});
