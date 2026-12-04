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

    const file = await h.quotations.downloadFile(q.id, 'csv', h.asCustomer);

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
});
