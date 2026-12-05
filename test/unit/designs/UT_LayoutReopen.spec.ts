import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ForbiddenError,
} from '../../../src/common/errors/index.js';
import type { UploadLayoutInput } from '../../../src/modules/designs/design-uploads.service.js';
import type { ProjectStatus } from '../../../src/modules/projects/entities/project.entity.js';
import type { Quotation } from '../../../src/modules/quotations/entities/quotation.entity.js';
import { caught, uploaded } from '../../helpers/index.js';
import { block, createDesignsHarness, drawing } from './designs-harness.js';

const REASON = 'Muốn đổi vị trí giường sang tường bên kia';

/**
 * Dự án PRODUCT_SELECTION: mặt bằng v1 (SUPERSEDED) → v2 (MAJOR, APPROVED), đợt LAYOUT_2D đã PAID; hai bản RENDER_3D
 * (bản đầu do hệ thống tạo + một bản MAJOR của Lead đang chờ khách).
 */
async function productSelection(status: ProjectStatus = 'PRODUCT_SELECTION') {
  const h = await createDesignsHarness({ projectStatus: status });
  h.catalog.findActiveCategoryIdsByCodes.mockResolvedValue(new Map([['SOFA', 'cat-sofa']]));
  const layoutMilestone = h.milestone('LAYOUT_2D');
  layoutMilestone.status = 'PAID';
  const l1 = h.addVersion({ versionType: 'LAYOUT_2D', status: 'SUPERSEDED', title: 'Mặt bằng v1' });
  h.addElement(l1, { dxfHandle: 'A1', categoryId: 'cat-sofa' });
  const l1Drawing = h.addDrawingAsset(l1, h.floors[0], 'L1-DXF');
  const l2 = h.addVersion({
    versionType: 'LAYOUT_2D',
    status: 'APPROVED',
    revisionType: 'MAJOR',
    parentVersionId: l1.id,
    approvedAt: h.clock.now(),
  });
  h.addElement(l2, { dxfHandle: 'B1', categoryId: 'cat-sofa' });
  h.addDrawingAsset(l2, h.floors[0], 'L2-DXF');
  layoutMilestone.approvedVersionId = l2.id;
  const r1 = h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT', parentVersionId: l2.id, status: 'SUPERSEDED' });
  const r2 = h.addVersion({
    versionType: 'RENDER_3D',
    sourceType: 'EDIT',
    parentVersionId: r1.id,
    revisionType: 'MAJOR',
    status: 'SUBMITTED',
  });
  return { h, l1, l2, r1, r2, l1Drawing, layoutMilestone };
}

const reupload = (overrides: Partial<UploadLayoutInput> = {}): UploadLayoutInput => ({
  title: 'Mặt bằng sửa sau khi mở lại',
  description: null,
  revisionType: 'MAJOR',
  addressedCommentIds: [],
  ...overrides,
});

describe('UT_LayoutReopen', () => {
  it('UT_LayoutReopen UTCID01 - mở lại từ bản SUPERSEDED → bản 2D mới chép từ bản đó, SUBMITTED (không chờ Lead), không ghi revision_requests; 2D APPROVED + mọi bản 3D → SUPERSEDED; dự án IN_DESIGN; email Lead + Staff', async () => {
    const { h, l1, l2, r1, r2, l1Drawing } = await productSelection();

    const detail = await h.layoutReopen.reopen(l1.id, h.asCustomer, REASON);

    expect(detail.version).toMatchObject({
      versionType: 'LAYOUT_2D',
      versionNo: 3,
      parentVersionId: l1.id,
      revisionType: 'MAJOR',
      sourceType: 'EDIT',
      status: 'SUBMITTED',
      title: 'Mở lại v1 theo yêu cầu của khách',
      createdById: h.lead.id,
    });
    expect(detail.awaitingDesigner).toBe(false);
    expect(detail.elements.map((e) => e.dxfHandle)).toEqual(['A1']);
    const assets = [...h.assetStore.values()].filter((a) => a.designVersionId === detail.version.id);
    expect(assets.map((a) => a.fileKey)).toEqual([l1Drawing.fileKey]);

    expect([l1.status, l2.status, r1.status, r2.status]).toEqual(['SUPERSEDED', 'SUPERSEDED', 'SUPERSEDED', 'SUPERSEDED']);
    expect(h.revisionStore.size).toBe(0);
    expect([...h.commentStore.values()]).toEqual([
      expect.objectContaining({
        designVersionId: detail.version.id,
        authorId: h.customer.id,
        content: REASON,
        status: 'OPEN',
        parentCommentId: null,
        designElementId: null,
      }),
    ]);
    expect((await h.projects.getProjectOrThrow(h.project.id)).status).toBe('IN_DESIGN');
    expect(h.mailer.sentTo(h.lead.email)).toHaveLength(1);
    expect(h.mailer.sentTo(h.staff.email)).toHaveLength(1);
    expect(h.mailer.sentTo(h.lead.email)[0].text).toContain(REASON);
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(0);
  });

  it('UT_LayoutReopen UTCID02 - mở lại từ chính bản APPROVED → bản mới có cha là bản đó; bản đó → SUPERSEDED', async () => {
    const { h, l2 } = await productSelection();
    const detail = await h.layoutReopen.reopen(l2.id, h.asCustomer, REASON);
    expect(detail.version).toMatchObject({ versionNo: 3, parentVersionId: l2.id, title: 'Mở lại v2 theo yêu cầu của khách' });
    expect(detail.elements.map((e) => e.dxfHandle)).toEqual(['B1']);
    expect(l2.status).toBe('SUPERSEDED');
    expect(l2.approvedAt).not.toBeNull();
  });

  it.each([
    ['dự án IN_DESIGN', 'PROJECT_NOT_REOPENABLE'],
    ['bản RENDER_3D', 'INVALID_DESIGN_VERSION'],
    ['bản 2D đang chờ duyệt', 'INVALID_DESIGN_VERSION_STATUS_TRANSITION'],
  ] as const)('UT_LayoutReopen UTCID03 - %s → BusinessRuleError %s, không đổi gì', async (situation, code) => {
    const { h, l1, r2 } = await productSelection(situation === 'dự án IN_DESIGN' ? 'IN_DESIGN' : 'PRODUCT_SELECTION');
    const target =
      situation === 'bản RENDER_3D'
        ? r2
        : situation === 'bản 2D đang chờ duyệt'
          ? h.addVersion({ versionType: 'LAYOUT_2D', status: 'SUBMITTED' })
          : l1;
    const before = h.stageOf('LAYOUT_2D').length;

    const error = await caught(h.layoutReopen.reopen(target.id, h.asCustomer, REASON));

    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe(code);
    expect(h.stageOf('LAYOUT_2D')).toHaveLength(before);
    expect(r2.status).toBe('SUBMITTED');
    expect(h.commentStore.size).toBe(0);
    expect(h.mailer.sentTo(h.lead.email)).toHaveLength(0);
  });

  it('UT_LayoutReopen UTCID04 - người gọi không phải khách của dự án → ForbiddenError NOT_PROJECT_CUSTOMER', async () => {
    const { h, l1 } = await productSelection();
    const error = await caught(h.layoutReopen.reopen(l1.id, h.asLead, REASON));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('NOT_PROJECT_CUSTOMER');
  });

  it('UT_LayoutReopen UTCID05 - bản vừa mở lại: duyệt ngay → COMMENTS_OPEN; Lead ADDRESS + khách ACCEPT comment lý do → duyệt được, không cần Lead upload', async () => {
    const { h, l1 } = await productSelection();
    const { version } = await h.layoutReopen.reopen(l1.id, h.asCustomer, REASON);
    const reason = [...h.commentStore.values()][0];
    const reopened = h.versionStore.get(version.id)!;

    const blocked = await caught(h.designProducts.approve(version.id, h.asCustomer));
    expect(blocked).toBeInstanceOf(BusinessRuleError);
    expect(blocked.code).toBe('COMMENTS_OPEN');
    expect(reopened.status).toBe('SUBMITTED');

    // 2D mở khóa comment (dự án về IN_DESIGN): Lead đánh dấu đã xử lý ngay trên bản này, khách chấp nhận.
    await h.designComments.changeCommentStatus(reason.id, h.asLead, { action: 'ADDRESS' });
    await h.designComments.changeCommentStatus(reason.id, h.asCustomer, { action: 'ACCEPT' });
    expect(h.commentStore.get(reason.id)!.status).toBe('RESOLVED');

    await h.designProducts.approve(version.id, h.asCustomer);

    expect(reopened.status).toBe('APPROVED');
    expect(h.stageOf('LAYOUT_2D')).toHaveLength(3);
    expect((await h.projects.getProjectOrThrow(h.project.id)).status).toBe('PRODUCT_SELECTION');
    expect(h.stageOf('RENDER_3D').at(-1)).toMatchObject({ parentVersionId: version.id, status: 'SUBMITTED' });
  });

  it('UT_LayoutReopen UTCID06 - Lead upload bản sửa: tự chọn MAJOR (tính lượt 2D, đếm cả bản trước lần mở lại và chính lần mở lại); hết lượt → REVISION_LIMIT_REACHED, MINOR vẫn được', async () => {
    const { h, l1 } = await productSelection();
    h.contract.maxRevisionsPerStage = 3;
    const { version } = await h.layoutReopen.reopen(l1.id, h.asCustomer, REASON);
    const file = () => h.cad.register(`UP-${Math.random()}`, drawing([block({ handle: 'A1', x: 3 })]));

    const v4 = await h.uploads.uploadLayout(h.project.id, h.asLead, reupload(), { files: [uploaded(file(), 'a.dxf')] });
    expect(v4.version).toMatchObject({ versionNo: 4, revisionType: 'MAJOR', parentVersionId: version.id });
    expect(v4.awaitingDesigner).toBe(false);
    // Bản mở lại (SUBMITTED) bị thay như một bản chờ duyệt thường.
    expect(h.versionStore.get(version.id)!.status).toBe('SUPERSEDED');

    // v2 (trước lần mở lại) + v3 (bản mở lại) + v4 = 3 lượt Major = hết giới hạn.
    const limit = await caught(
      h.uploads.uploadLayout(h.project.id, h.asLead, reupload({ title: 'v5' }), { files: [uploaded(file(), 'b.dxf')] }),
    );
    expect(limit.code).toBe('REVISION_LIMIT_REACHED');
    const minor = await h.uploads.uploadLayout(h.project.id, h.asLead, reupload({ title: 'v5', revisionType: 'MINOR' }), {
      files: [uploaded(file(), 'c.dxf')],
    });
    expect(minor.version.revisionType).toBe('MINOR');
  });

  it('UT_LayoutReopen UTCID07 - comment lý do còn OPEN → khách duyệt lại bị COMMENTS_OPEN', async () => {
    const { h, l1 } = await productSelection();
    await h.layoutReopen.reopen(l1.id, h.asCustomer, REASON);
    const file = h.cad.register('UP-1', drawing([block({ handle: 'A1', x: 3 })]));
    const v4 = await h.uploads.uploadLayout(h.project.id, h.asLead, reupload(), { files: [uploaded(file, 'a.dxf')] });

    const error = await caught(h.designProducts.approve(v4.version.id, h.asCustomer));
    expect(error.code).toBe('COMMENTS_OPEN');
  });

  it('UT_LayoutReopen UTCID08 - duyệt lại 2D → bản RENDER_3D đầu mới (version_no nối tiếp, chờ Lead), lượt Major 3D tính lại từ đầu, đợt LAYOUT_2D không phát hành lại', async () => {
    const { h, l1, l2, layoutMilestone } = await productSelection();
    await h.layoutReopen.reopen(l1.id, h.asCustomer, REASON);
    const comment = [...h.commentStore.values()][0];
    const file = h.cad.register('UP-1', drawing([block({ handle: 'A1', x: 3 })]));
    const v4 = await h.uploads.uploadLayout(
      h.project.id,
      h.asLead,
      reupload({ addressedCommentIds: [comment.id] }),
      { files: [uploaded(file, 'a.dxf')] },
    );
    const milestoneBefore = { ...layoutMilestone };
    const mailsBefore = h.mailer.sent.length;

    await h.designProducts.approve(v4.version.id, h.asCustomer);

    expect(v4.version.status).toBe('APPROVED');
    expect(l2.status).toBe('SUPERSEDED');
    expect((await h.projects.getProjectOrThrow(h.project.id)).status).toBe('PRODUCT_SELECTION');
    const renders = h.stageOf('RENDER_3D');
    expect(renders.map((v) => [v.versionNo, v.status])).toEqual([
      [1, 'SUPERSEDED'],
      [2, 'SUPERSEDED'],
      [3, 'SUBMITTED'],
    ]);
    expect(renders[2]).toMatchObject({ parentVersionId: v4.version.id, revisionType: null });
    const list = await h.designs.listVersions(h.project.id, h.asLead, 'RENDER_3D');
    expect(list.awaitingDesignerId).toBe(renders[2].id);
    // Bản 3D MAJOR cũ (trước lần mở lại) không còn tính.
    expect(list.revisionLimit.used).toBe(0);
    // Đợt mặt bằng đã PAID: giữ nguyên, không gửi yêu cầu thanh toán.
    expect(layoutMilestone).toMatchObject({
      status: milestoneBefore.status,
      approvedVersionId: l2.id,
      dueDate: milestoneBefore.dueDate,
    });
    expect(h.mailer.sent.length).toBe(mailsBefore);
  });

  it('UT_LayoutReopen UTCID09 - sau khi duyệt lại 2D, Lead lưu bản 3D: lần đầu MINOR, sau đó MAJOR tính từ 0 của vòng mới', async () => {
    const { h, l1 } = await productSelection();
    // Mở lại tính 1 lượt Major: cần còn lượt lúc mở lại (v2 đã dùng 1).
    h.contract.maxRevisionsPerStage = 2;
    await h.layoutReopen.reopen(l1.id, h.asCustomer, REASON);
    h.contract.maxRevisionsPerStage = 1;
    const comment = [...h.commentStore.values()][0];
    const file = h.cad.register('UP-1', drawing([block({ handle: 'A1', x: 3 })]));
    // Mặt bằng: v2 + v3 (bản mở lại) MAJOR đã vượt giới hạn → Lead upload MINOR.
    const v4 = await h.uploads.uploadLayout(
      h.project.id,
      h.asLead,
      reupload({ revisionType: 'MINOR', addressedCommentIds: [comment.id] }),
      { files: [uploaded(file, 'a.dxf')] },
    );
    await h.designProducts.approve(v4.version.id, h.asCustomer);
    const first = h.stageOf('RENDER_3D').at(-1)!;
    const sofa = h.addProduct({ categoryId: 'cat-sofa' });
    const element = (await h.designs.getVersion(first.id, h.asLead)).elements[0];
    const save = (versionId: string, elementId: string, productId: string, revisionType: 'MINOR' | 'MAJOR') =>
      h.designProducts.saveEdit(versionId, h.asLead, {
        title: 'Chọn sofa',
        description: null,
        revisionType,
        selections: [{ elementId, productId }],
        overrides: [],
        chooseAllRemaining: false,
        addressedCommentIds: [],
        roomDraftIds: [],
      });

    // Lần lưu đầu từ bản do hệ thống tạo: luôn MINOR (bỏ qua MAJOR gửi lên).
    const saved = await save(first.id, element.id, sofa.id, 'MAJOR');
    expect(saved.version.revisionType).toBe('MINOR');
    let list = await h.designs.listVersions(h.project.id, h.asLead, 'RENDER_3D');
    expect(list.revisionLimit).toMatchObject({ limit: 1, used: 0, remaining: 1 });

    // Vòng cũ đã có 1 bản 3D MAJOR (= giới hạn) nhưng không còn tính: MAJOR vẫn được.
    const other = h.addProduct({ categoryId: 'cat-sofa', name: 'Sofa vải' });
    const major = await save(saved.version.id, saved.elements[0].id, other.id, 'MAJOR');
    expect(major.version.revisionType).toBe('MAJOR');
    list = await h.designs.listVersions(h.project.id, h.asLead, 'RENDER_3D');
    expect(list.revisionLimit).toMatchObject({ limit: 1, used: 1, remaining: 0 });
  });

  it('UT_LayoutReopen UTCID10 - còn lượt Major → bản mở lại là MAJOR (nhãn v3), lượt còn lại của 2D giảm 1', async () => {
    const { h, l1 } = await productSelection();
    h.contract.maxRevisionsPerStage = 3;
    const before = (await h.designs.listVersions(h.project.id, h.asLead, 'LAYOUT_2D')).revisionLimit;
    expect(before).toMatchObject({ limit: 3, used: 1, remaining: 2 });

    const detail = await h.layoutReopen.reopen(l1.id, h.asCustomer, REASON);

    expect(detail.version.revisionType).toBe('MAJOR');
    expect(detail.label).toBe('v3');
    const after = (await h.designs.listVersions(h.project.id, h.asLead, 'LAYOUT_2D')).revisionLimit;
    expect(after).toMatchObject({ limit: 3, used: 2, remaining: 1 });
  });

  it('UT_LayoutReopen UTCID11 - hết lượt Major → 422 REVISION_LIMIT_REACHED (reason LAYOUT_REOPEN), không tạo bản, dự án vẫn PRODUCT_SELECTION', async () => {
    const { h, l1, l2, r2 } = await productSelection();
    h.contract.maxRevisionsPerStage = 1;
    const before = h.stageOf('LAYOUT_2D').length;

    const error = await caught(h.layoutReopen.reopen(l1.id, h.asCustomer, REASON));

    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('REVISION_LIMIT_REACHED');
    expect(error.details).toEqual({ used: 1, limit: 1, reason: 'LAYOUT_REOPEN' });
    expect(h.stageOf('LAYOUT_2D')).toHaveLength(before);
    expect([l2.status, r2.status]).toEqual(['APPROVED', 'SUBMITTED']);
    expect(h.commentStore.size).toBe(0);
    expect((await h.projects.getProjectOrThrow(h.project.id)).status).toBe('PRODUCT_SELECTION');
    expect(h.mailer.sentTo(h.lead.email)).toHaveLength(0);
  });

  /** Dự án QUOTING: bản 3D cuối đã APPROVED, báo giá mới nhất (revision 2) ở `status`, kèm một báo giá cũ. */
  async function quoting(status: Quotation['status']) {
    const s = await productSelection('QUOTING');
    s.r2.status = 'APPROVED';
    s.h.addQuotation(s.r2, 'CHANGES_REQUESTED', 1);
    const quotation = s.h.addQuotation(s.r2, status, 2);
    return { ...s, quotation };
  }

  it.each(['SENT', 'DRAFT'] as const)(
    'UT_LayoutReopen UTCID12 - dự án QUOTING + báo giá %s → báo giá CHANGES_REQUESTED, mọi bản 3D SUPERSEDED, dự án IN_DESIGN, bản 2D mới SUBMITTED; email "Báo giá hiện tại đã bị hủy"',
    async (status) => {
      const { h, l1, l2, r1, r2, quotation } = await quoting(status);

      const detail = await h.layoutReopen.reopen(l1.id, h.asCustomer, REASON);

      expect(quotation.status).toBe('CHANGES_REQUESTED');
      expect(h.quotationStates.get(quotation.id)).toBe('CHANGES_REQUESTED');
      expect([l2.status, r1.status, r2.status]).toEqual(['SUPERSEDED', 'SUPERSEDED', 'SUPERSEDED']);
      expect(detail.version).toMatchObject({
        versionType: 'LAYOUT_2D',
        status: 'SUBMITTED',
        revisionType: 'MAJOR',
        parentVersionId: l1.id,
      });
      expect((await h.projects.getProjectOrThrow(h.project.id)).status).toBe('IN_DESIGN');
      // Không tạo yêu cầu sửa 3D (bản 3D bị SUPERSEDED, không đi qua reopenApprovedRender).
      expect(h.revisionStore.size).toBe(0);
      for (const email of [h.lead.email, h.staff.email]) {
        const [mail] = h.mailer.sentTo(email);
        expect(mail.text).toContain('Báo giá hiện tại đã bị hủy');
        expect(mail.html).toContain('Báo giá hiện tại đã bị hủy');
      }
    },
  );

  it('UT_LayoutReopen UTCID13 - dự án PRODUCT_SELECTION → email không nhắc hủy báo giá, không đụng báo giá', async () => {
    const { h, l1 } = await productSelection();
    await h.layoutReopen.reopen(l1.id, h.asCustomer, REASON);
    expect(h.mailer.sentTo(h.lead.email)[0].text).not.toContain('Báo giá hiện tại đã bị hủy');
    expect(h.quotations.findLatestByProjectForUpdate).not.toHaveBeenCalled();
  });

  it('UT_LayoutReopen UTCID14 - dự án QUOTING + báo giá ACCEPTED → 422 QUOTATION_ALREADY_ACCEPTED, không đổi gì', async () => {
    const { h, l1, l2, r2, quotation } = await quoting('ACCEPTED');
    const before = h.stageOf('LAYOUT_2D').length;

    const error = await caught(h.layoutReopen.reopen(l1.id, h.asCustomer, REASON));

    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('QUOTATION_ALREADY_ACCEPTED');
    expect(error.details).toEqual({ quotationId: quotation.id });
    expect(quotation.status).toBe('ACCEPTED');
    expect(h.quotations.saveState).not.toHaveBeenCalled();
    expect(h.stageOf('LAYOUT_2D')).toHaveLength(before);
    expect([l2.status, r2.status]).toEqual(['APPROVED', 'APPROVED']);
    expect(h.commentStore.size).toBe(0);
    expect((await h.projects.getProjectOrThrow(h.project.id)).status).toBe('QUOTING');
    expect(h.mailer.sentTo(h.lead.email)).toHaveLength(0);
  });

  it('UT_LayoutReopen UTCID15 - dự án QUOTING + hết lượt Major → 422 REVISION_LIMIT_REACHED, báo giá và dự án không đổi', async () => {
    const { h, l1, l2, r2, quotation } = await quoting('SENT');
    h.contract.maxRevisionsPerStage = 1;
    const before = h.stageOf('LAYOUT_2D').length;

    const error = await caught(h.layoutReopen.reopen(l1.id, h.asCustomer, REASON));

    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('REVISION_LIMIT_REACHED');
    expect(quotation.status).toBe('SENT');
    expect(h.quotations.saveState).not.toHaveBeenCalled();
    expect(h.stageOf('LAYOUT_2D')).toHaveLength(before);
    expect([l2.status, r2.status]).toEqual(['APPROVED', 'APPROVED']);
    expect((await h.projects.getProjectOrThrow(h.project.id)).status).toBe('QUOTING');
    expect(h.mailer.sentTo(h.lead.email)).toHaveLength(0);
  });
});
