import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { BusinessRuleError } from '../../../src/common/errors/index.js';
import { caught } from '../../helpers/index.js';
import { createQuotationsHarness } from './quotations-harness.js';

/** Bản RENDER_3D vừa được khách duyệt (dự án QUOTING). Ngân sách 500 triệu, dung sai 10% → giới hạn 550 triệu; phí thiết kế 100 triệu. */
async function setup() {
  const h = await createQuotationsHarness({ projectStatus: 'QUOTING' });
  const v = h.addVersion({ versionType: 'RENDER_3D', status: 'APPROVED', sourceType: 'EDIT' });
  const approve = () =>
    h.quotations.createFromApprovedVersion({ versionId: v.id, projectId: h.project.id, actorId: h.customer.id });
  const only = () => [...h.quotationStore.values()][0];
  return { h, v, approve, only };
}

describe('UT_Quotation', () => {
  it('UT_Quotation UTCID01 - 12 sản phẩm đã chọn, tổng ≤ budget_max × (1 + dung sai) → báo giá DRAFT; within_budget = true; Tổng = Σ SL × đơn giá + phí thiết kế (decimal)', async () => {
    const { h, v, approve, only } = await setup();
    const lines = [
      ['12345678.90', '1', 'FURNITURE'],
      ['2500000.55', '4', 'FURNITURE'],
      ['799999.99', '3', 'LIGHTING'],
      ['150000.10', '10', 'DECOR'],
      ['33333333.33', '1', 'FURNITURE'],
      ['450000.45', '2.5', 'FINISHING'],
      ['1000000.00', '1', 'LIGHTING'],
      ['0.01', '7', 'DECOR'],
      ['9999999.99', '2', 'FURNITURE'],
      ['123456.78', '1', 'OTHER'],
      ['5000000.00', '1', 'FINISHING'],
      ['777777.77', '3', 'DECOR'],
    ] as const;
    for (const [price, qty, cat] of lines) h.addSelected(v, price, qty, cat);

    await approve();

    const q = only();
    const subtotal = lines.reduce(
      (s, [price, qty]) => s.plus(new Decimal(price).times(qty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)),
      new Decimal(0),
    );
    expect(q.items).toHaveLength(12);
    expect(q).toMatchObject({
      status: 'DRAFT',
      withinBudget: true,
      revisionNo: 1,
      designFee: '100000000.00',
      productsSubtotal: subtotal.toFixed(2),
      totalAmount: subtotal.plus('100000000').toFixed(2),
    });
    expect(q.quotationNo).toBe(`Q-${h.project.code}-1`);
    expect(q.costBreakdown.DESIGN_FEE).toBe('100000000.00');
    // Tổng theo nhóm chi phí cộng lại đúng bằng tổng tiền.
    const sum = Object.values(q.costBreakdown).reduce((s, x) => s.plus(x), new Decimal(0));
    expect(sum.toFixed(2)).toBe(q.totalAmount);
  });

  it('UT_Quotation UTCID02 - Tổng = budget_max × (1 + dung sai) → within_budget = true', async () => {
    const { h, v, approve, only } = await setup();
    h.addSelected(v, '450000000.00'); // + phí 100 triệu = 550 triệu
    await approve();
    expect(only().totalAmount).toBe('550000000.00');
    expect(only().withinBudget).toBe(true);
  });

  it('UT_Quotation UTCID03 - Tổng = budget_max × (1 + dung sai) + 1 → within_budget = false', async () => {
    const { h, v, approve, only } = await setup();
    h.addSelected(v, '450000001.00');
    await approve();
    expect(only().totalAmount).toBe('550000001.00');
    expect(only().withinBudget).toBe(false);
  });

  it('UT_Quotation UTCID04 - Staff gửi với valid_until tương lai → SENT; khách nhận email', async () => {
    const { h, v } = await setup();
    const q = h.addQuotation(v, 'DRAFT');
    await h.quotations.update(q.id, h.asStaff, { validUntil: '2026-12-20' });

    const detail = await h.quotations.send(q.id, h.asStaff);

    expect(detail.quotation).toMatchObject({ status: 'SENT', validUntil: '2026-12-20' });
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(1);
    expect(detail.budgetLimit).toBe('550000000.00');
  });

  it('UT_Quotation UTCID05 - valid_until trong quá khứ → bị chặn 422 (BusinessRuleError QUOTATION_VALID_UNTIL_PAST)', async () => {
    const { h, v } = await setup();
    const q = h.addQuotation(v, 'DRAFT');
    const error = await caught(h.quotations.update(q.id, h.asStaff, { validUntil: '2026-11-30' }));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('QUOTATION_VALID_UNTIL_PAST');
    expect(q.validUntil).toBeNull();

    // Hạn đã lưu nhưng nay đã qua → gửi cũng bị chặn.
    q.validUntil = '2026-11-30';
    const send = await caught(h.quotations.send(q.id, h.asStaff));
    expect(send.code).toBe('QUOTATION_VALID_UNTIL_PAST');
    expect(q.status).toBe('DRAFT');
  });

  it('UT_Quotation UTCID06 - gửi khi không còn DRAFT → BusinessRuleError INVALID_QUOTATION_STATUS_TRANSITION', async () => {
    const { h, v } = await setup();
    const q = h.addQuotation(v, 'SENT', { validUntil: '2026-12-20' });
    const error = await caught(h.quotations.send(q.id, h.asStaff));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_QUOTATION_STATUS_TRANSITION');
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(0);
  });
});
