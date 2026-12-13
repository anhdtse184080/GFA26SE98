import { describe, expect, it } from 'vitest';
import { BadRequestError } from '../../../src/common/errors/index.js';
import { caught } from '../../helpers/index.js';
import { createPaymentsHarness } from './payments-harness.js';

describe('UT_PaymentWebhook', () => {
  it('UT_PaymentWebhook UTCID01 - chữ ký đúng, orderCode có, đã trả → giao dịch SUCCESS; đợt PAID; đợt DEPOSIT: dự án sang IN_DESIGN (Excel ghi REQUIREMENT_ANALYSIS)', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'INVOICED';
    const tx = h.addPendingTransaction(deposit, 2_000_001);

    await h.payments.handleWebhook(
      'payos',
      h.gateway.buildWebhook({ orderCode: 2_000_001, amount: 30_000_000, reference: 'FT123' }),
    );

    expect(tx.status).toBe('SUCCESS');
    expect(tx.note).toBe('Mã giao dịch ngân hàng: FT123');
    expect(deposit.status).toBe('PAID');
    expect(deposit.paidAt).toEqual(h.clock.now());
    // Code thật: CONTRACT_PENDING → IN_DESIGN (bước REQUIREMENT_ANALYSIS chưa dùng, xem TODO ở entity).
    expect(h.project.status).toBe('IN_DESIGN');
    expect(h.mailer.sentTo(h.staff.email)).toHaveLength(1);
    expect(h.mailer.sentTo(h.lead.email)).toHaveLength(1);
  });

  it('UT_PaymentWebhook UTCID02 - chữ ký sai → BadRequestError INVALID_WEBHOOK_SIGNATURE; không đổi trạng thái', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'INVOICED';
    const tx = h.addPendingTransaction(deposit, 2_000_002);

    const error = await caught(
      h.payments.handleWebhook(
        'PAYOS',
        h.gateway.buildWebhook({ orderCode: 2_000_002, amount: 30_000_000 }, false),
      ),
    );
    expect(error).toBeInstanceOf(BadRequestError);
    expect(error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    expect(tx.status).toBe('PENDING');
    expect(deposit.status).toBe('INVOICED');
    expect(h.project.status).toBe('CONTRACT_PENDING');
  });

  it('UT_PaymentWebhook UTCID03 - orderCode không có trong hệ thống → trả 200 và bỏ qua', async () => {
    const h = await createPaymentsHarness();
    await expect(
      h.payments.handleWebhook(
        'PAYOS',
        h.gateway.buildWebhook({ orderCode: 123, amount: 1 }),
      ),
    ).resolves.toBeUndefined();
    expect(h.uow.runs).toBe(0);
    expect(h.paymentsRepo.saveStatus).not.toHaveBeenCalled();
  });

  it('UT_PaymentWebhook UTCID04 - cùng webhook nhận hai lần → lần hai không có tác dụng (idempotent)', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'INVOICED';
    const tx = h.addPendingTransaction(deposit, 2_000_004);
    const body = h.gateway.buildWebhook({ orderCode: 2_000_004, amount: 30_000_000 });

    await h.payments.handleWebhook('PAYOS', body);
    const firstPaidAt = deposit.paidAt;
    h.clock.advanceMinutes(5);
    await h.payments.handleWebhook('PAYOS', body);

    expect(tx.status).toBe('SUCCESS');
    expect(deposit.paidAt).toEqual(firstPaidAt);
    expect(h.paymentsRepo.saveStatus).toHaveBeenCalledTimes(1);
    expect(h.repo.saveMilestonePayment).toHaveBeenCalledTimes(1);
    expect(h.mailer.sentTo(h.staff.email)).toHaveLength(1);
  });

  it('UT_PaymentWebhook UTCID05 - đợt FINAL trả xong, mọi đợt đã PAID → hợp đồng và dự án COMPLETED', async () => {
    const h = await createPaymentsHarness({ projectStatus: 'QUOTING' });
    for (const m of h.contract.milestones!) m.status = 'PAID';
    const final = h.milestone('FINAL_PACKAGE');
    final.status = 'INVOICED';
    h.addPendingTransaction(final, 2_000_005);

    await h.payments.handleWebhook(
      'PAYOS',
      h.gateway.buildWebhook({ orderCode: 2_000_005, amount: 20_000_000 }),
    );

    expect(final.status).toBe('PAID');
    expect(h.contract.status).toBe('COMPLETED');
    expect(h.contract.completedAt).toEqual(h.clock.now());
    expect(h.project.status).toBe('COMPLETED');
    expect(h.repo.saveCompletion).toHaveBeenCalledWith(h.contract);
  });
});
