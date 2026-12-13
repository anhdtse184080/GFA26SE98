import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
} from '../../../src/common/errors/index.js';
import { authOf, caught, makeQuotationItem, makeUser } from '../../helpers/index.js';
import { createQuotationsHarness } from './quotations-harness.js';

/** Dự án QUOTING, bản RENDER_3D đã duyệt, báo giá SENT hạn 15/12/2026 (hôm nay 01/12/2026 giờ VN). */
async function setup() {
  const h = await createQuotationsHarness({ projectStatus: 'QUOTING' });
  const v = h.addVersion({ versionType: 'RENDER_3D', status: 'APPROVED', sourceType: 'EDIT' });
  const q = h.addQuotation(v, 'SENT', { validUntil: '2026-12-15' });
  return { h, v, q };
}

describe('UT_QuotationDecision', () => {
  it('UT_QuotationDecision UTCID01 - báo giá SENT, chưa hết hạn → ACCEPTED; giai đoạn bàn giao bắt đầu', async () => {
    const { h, v, q } = await setup();

    const detail = await h.quotations.accept(q.id, h.asCustomer);

    expect(detail.quotation.status).toBe('ACCEPTED');
    expect(detail.quotation.acceptedAt).toEqual(h.clock.now());
    expect(h.mailer.sentTo(h.staff.email)).toHaveLength(1);
    // Bàn giao mở: hồ sơ của version ở trạng thái NOT_SUBMITTED (trước đó: QUOTATION_NOT_ACCEPTED).
    const handover = await h.handover.getHandover(v.id, h.asLead);
    expect(handover.status).toBe('NOT_SUBMITTED');
    expect(handover.milestone.stageType).toBe('FINAL_PACKAGE');
  });

  it('UT_QuotationDecision UTCID02 - báo giá đã hết hạn → BusinessRuleError QUOTATION_EXPIRED', async () => {
    const { h, q } = await setup();
    q.validUntil = '2026-11-30';
    const error = await caught(h.quotations.accept(q.id, h.asCustomer));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('QUOTATION_EXPIRED');
    expect(q.status).toBe('SENT');
  });

  it('UT_QuotationDecision UTCID03 - yêu cầu đổi kèm lý do → CHANGES_REQUESTED; dự án về PRODUCT_SELECTION', async () => {
    const { h, v, q } = await setup();

    const detail = await h.quotations.requestChanges(q.id, 'Giảm ngân sách sofa', h.asCustomer);

    expect(detail.quotation.status).toBe('CHANGES_REQUESTED');
    expect(h.project.status).toBe('PRODUCT_SELECTION');
    expect(v.status).toBe('REVISION_REQUESTED');
    const request = [...h.revisionStore.values()][0];
    expect(request).toMatchObject({ designVersionId: v.id, content: 'Giảm ngân sách sofa', status: 'OPEN' });
    expect(h.mailer.sentTo(h.staff.email)).toHaveLength(1);
    const [leadMail] = h.mailer.sentTo(h.lead.email);
    expect(leadMail.text).toContain('Giảm ngân sách sofa');
  });

  it('Gia hạn báo giá đã hết hạn → vẫn SENT, hạn mới, khách nhận email và chấp nhận được; tổng tiền giữ nguyên', async () => {
    const { h, q } = await setup();
    q.validUntil = '2026-11-30';
    const total = q.totalAmount;

    const extended = await h.quotations.extend(q.id, h.asStaff, '2026-12-01');

    expect(extended.quotation).toMatchObject({ status: 'SENT', validUntil: '2026-12-01', totalAmount: total });
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(1);
    const accepted = await h.quotations.accept(q.id, h.asCustomer);
    expect(accepted.quotation.status).toBe('ACCEPTED');
  });

  it('Gia hạn bị chặn: hạn mới đã qua → QUOTATION_VALID_UNTIL_PAST; báo giá DRAFT / đã trả lời → INVALID_QUOTATION_STATUS_TRANSITION', async () => {
    const { h, v, q } = await setup();
    const past = await caught(h.quotations.extend(q.id, h.asStaff, '2026-11-30'));
    expect(past.code).toBe('QUOTATION_VALID_UNTIL_PAST');
    const earlier = await caught(h.quotations.extend(q.id, h.asStaff, '2026-12-10'));
    expect(earlier.code).toBe('QUOTATION_VALID_UNTIL_NOT_LATER');
    expect(q.validUntil).toBe('2026-12-15');
    for (const status of ['DRAFT', 'ACCEPTED', 'CHANGES_REQUESTED'] as const) {
      const other = h.addQuotation(v, status);
      const error = await caught(h.quotations.extend(other.id, h.asStaff, '2026-12-20'));
      expect(error.code).toBe('INVALID_QUOTATION_STATUS_TRANSITION');
    }
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(0);
  });

  it('UT_QuotationDecision UTCID06 - còn lượt yêu cầu đổi (đã dùng limit − 1) → CHANGES_REQUESTED; detail trả changeRequestsUsed / changeRequestLimit', async () => {
    const { h, v, q } = await setup();
    const limit = h.contract.maxRevisionsPerStage;
    for (let i = 0; i < limit - 1; i++) h.addQuotation(v, 'CHANGES_REQUESTED');

    const before = await h.quotations.getDetail(q.id, h.asCustomer);
    expect(before).toMatchObject({ changeRequestsUsed: limit - 1, changeRequestLimit: limit });

    const detail = await h.quotations.requestChanges(q.id, 'Đổi rèm', h.asCustomer);

    expect(detail.quotation.status).toBe('CHANGES_REQUESTED');
    expect(detail).toMatchObject({ changeRequestsUsed: limit, changeRequestLimit: limit });
    expect(h.quotationsRepo.countChangeRequestsByVersionIds).toHaveBeenCalledWith([v.id]);
  });

  it('UT_QuotationDecision UTCID07 - đã dùng hết lượt (used = limit) → BusinessRuleError QUOTATION_CHANGE_LIMIT_REACHED { limit, used }; không đổi gì', async () => {
    const { h, v, q } = await setup();
    const limit = h.contract.maxRevisionsPerStage;
    for (let i = 0; i < limit; i++) h.addQuotation(v, 'CHANGES_REQUESTED');

    const error = await caught(h.quotations.requestChanges(q.id, 'Đổi lần nữa', h.asCustomer));

    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('QUOTATION_CHANGE_LIMIT_REACHED');
    expect(error.details).toEqual({ limit, used: limit });
    expect(q.status).toBe('SENT');
    expect(v.status).toBe('APPROVED');
    expect(h.project.status).toBe('QUOTING');
    expect(h.revisionStore.size).toBe(0);
  });

  it('UT_QuotationDecision UTCID08 - hết lượt yêu cầu đổi → khách vẫn chấp nhận được (ACCEPTED)', async () => {
    const { h, v, q } = await setup();
    for (let i = 0; i < h.contract.maxRevisionsPerStage; i++) h.addQuotation(v, 'CHANGES_REQUESTED');

    const detail = await h.quotations.accept(q.id, h.asCustomer);

    expect(detail.quotation.status).toBe('ACCEPTED');
  });

  it('UT_QuotationDecision UTCID09 - mở lại bản 2D ở giữa (vòng 3D mới) → báo giá CHANGES_REQUESTED của vòng cũ không tính, yêu cầu đổi được', async () => {
    const h = await createQuotationsHarness({ projectStatus: 'QUOTING' });
    const limit = h.contract.maxRevisionsPerStage;
    const layoutA = h.addVersion({ versionType: 'LAYOUT_2D', status: 'SUPERSEDED' });
    const layoutB = h.addVersion({ versionType: 'LAYOUT_2D', status: 'APPROVED', parentVersionId: layoutA.id });
    // Vòng 3D cũ (bản 3D đầu từ layoutA): đã dùng hết lượt, kể cả báo giá bị hủy khi khách mở lại bản 2D.
    const oldRender = h.addVersion({ versionType: 'RENDER_3D', status: 'SUPERSEDED', sourceType: 'EDIT', parentVersionId: layoutA.id });
    for (let i = 0; i < limit; i++) h.addQuotation(oldRender, 'CHANGES_REQUESTED');
    // Vòng 3D mới: bản 3D đầu tạo khi duyệt lại layoutB.
    const v = h.addVersion({ versionType: 'RENDER_3D', status: 'APPROVED', sourceType: 'EDIT', parentVersionId: layoutB.id });
    const q = h.addQuotation(v, 'SENT', { validUntil: '2026-12-15' });

    const before = await h.quotations.getDetail(q.id, h.asCustomer);
    expect(before).toMatchObject({ changeRequestsUsed: 0, changeRequestLimit: limit });

    const detail = await h.quotations.requestChanges(q.id, 'Đổi đèn', h.asCustomer);

    expect(detail.quotation.status).toBe('CHANGES_REQUESTED');
    expect(detail.changeRequestsUsed).toBe(1);
    expect(h.quotationsRepo.countChangeRequestsByVersionIds).toHaveBeenLastCalledWith([v.id]);
  });

  it('UT_QuotationDecision UTCID10 - báo giá bị hủy do mở lại mặt bằng (cancelReason LAYOUT_REOPENED) không tính vào changeRequestsUsed; list / detail trả cancelReason', async () => {
    const { h, v, q } = await setup();
    const limit = h.contract.maxRevisionsPerStage;
    const cancelled = h.addQuotation(v, 'CHANGES_REQUESTED', { cancelReason: 'LAYOUT_REOPENED' });
    for (let i = 0; i < limit - 1; i++) h.addQuotation(v, 'CHANGES_REQUESTED');

    const before = await h.quotations.getDetail(q.id, h.asCustomer);
    expect(before).toMatchObject({ changeRequestsUsed: limit - 1, changeRequestLimit: limit });
    expect(before.quotation.cancelReason).toBeNull();

    // Còn đúng 1 lượt (báo giá bị hủy không tính) → yêu cầu đổi được.
    const detail = await h.quotations.requestChanges(q.id, 'Đổi rèm', h.asCustomer);
    expect(detail.changeRequestsUsed).toBe(limit);

    const list = await h.quotations.list(h.project.id, h.asStaff);
    expect(list.find((x) => x.id === cancelled.id)?.cancelReason).toBe('LAYOUT_REOPENED');
    expect(h.quotationsRepo.attachCancelReasons).toHaveBeenCalled();
  });

  it('UT_QuotationDecision UTCID04 - người gọi không phải customer của dự án → ForbiddenError NOT_PROJECT_CUSTOMER (người ngoài dự án: NotFoundError QUOTATION_NOT_FOUND)', async () => {
    const { h, q } = await setup();
    const staff = await caught(h.quotations.accept(q.id, h.asStaff));
    expect(staff).toBeInstanceOf(ForbiddenError);
    expect(staff.code).toBe('NOT_PROJECT_CUSTOMER');

    const stranger = await caught(h.quotations.accept(q.id, authOf(makeUser('CUSTOMER'))));
    expect(stranger).toBeInstanceOf(NotFoundError);
    expect(stranger.code).toBe('QUOTATION_NOT_FOUND');
    expect(q.status).toBe('SENT');
  });

  it('UT_QuotationDecision UTCID05 - xuất CSV → các dòng khớp dòng báo giá', async () => {
    const { h, q } = await setup();
    q.items = [
      makeQuotationItem({ quotationId: q.id, productNameSnapshot: 'Sofa da, 3 chỗ', costCategory: 'FURNITURE', quantity: '1.00', unitPrice: '15000000.00', lineTotal: '15000000.00' }),
      makeQuotationItem({ quotationId: q.id, productNameSnapshot: 'Đèn "Nova"', costCategory: 'LIGHTING', unit: 'SET', quantity: '2.00', unitPrice: '1250000.50', lineTotal: '2500001.00' }),
    ];

    const file = await h.quotations.downloadFile(q.id, 'csv', h.asStaff);

    expect(file.contentType).toBe('text/csv; charset=utf-8');
    expect(file.fileName).toBe(`${q.quotationNo}.csv`);
    const text = file.data.toString('utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff); // UTF-8 BOM cho Excel
    const rows = text.slice(1).split('\r\n');
    expect(rows[0]).toBe('Nhóm,Tên sản phẩm,Nhà cung cấp,Đơn vị,Số lượng,Đơn giá,Thành tiền');
    expect(rows[1]).toBe('Nội thất,"Sofa da, 3 chỗ",,cái,1.00,15000000.00,15000000.00');
    expect(rows[2]).toBe('Chiếu sáng,"Đèn ""Nova""",,bộ,2.00,1250000.50,2500001.00');
    expect(rows).toContain(`,Tổng cộng,,,,,${q.totalAmount}`);
  });

  it('UT_QuotationDecision UTCID06 - khách chỉ tải file báo giá khi dự án COMPLETED', async () => {
    const { h, q } = await setup();

    const locked = await caught(h.quotations.downloadFile(q.id, 'csv', h.asCustomer));
    expect(locked).toBeInstanceOf(ForbiddenError);
    expect(locked.code).toBe('QUOTATION_DOWNLOAD_LOCKED');

    h.project.status = 'COMPLETED';
    const file = await h.quotations.downloadFile(q.id, 'csv', h.asCustomer);
    expect(file.fileName).toBe(`${q.quotationNo}.csv`);
  });
});
