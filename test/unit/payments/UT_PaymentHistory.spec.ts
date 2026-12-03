import { describe, expect, it } from 'vitest';
import { NotFoundError } from '../../../src/common/errors/index.js';
import { authOf, caught, makeUser } from '../../helpers/index.js';
import { createPaymentsHarness } from './payments-harness.js';

describe('UT_PaymentHistory', () => {
  it('UT_PaymentHistory UTCID01 - customer của hợp đồng xem giao dịch → trả giao dịch', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'INVOICED';
    const tx = h.addPendingTransaction(deposit, 3_000_001);
    h.gateway.configured = false; // không đối soát, chỉ đọc

    const got = await h.payments.getTransaction(tx.id, h.asCustomer);
    expect(got).toBe(tx);
    expect(got.status).toBe('PENDING');
  });

  it('UT_PaymentHistory UTCID02 - giao dịch PENDING, PayOS báo đã trả → giao dịch và đợt chuyển sang đã trả', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'INVOICED';
    const tx = h.addPendingTransaction(deposit, 3_000_002);
    h.gateway.markPaid(3_000_002);

    const got = await h.payments.getTransaction(tx.id, h.asCustomer);

    expect(got.status).toBe('SUCCESS');
    expect(deposit.status).toBe('PAID');
    expect(h.project.status).toBe('IN_DESIGN');
  });

  it('UT_PaymentHistory UTCID03 - customer của dự án khác → bị chặn (code thật NotFoundError PAYMENT_TRANSACTION_NOT_FOUND)', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'INVOICED';
    const tx = h.addPendingTransaction(deposit, 3_000_003);
    const other = makeUser('CUSTOMER');

    const error = await caught(h.payments.getTransaction(tx.id, authOf(other)));
    // Excel ghi ForbiddenError; code thật trả 404 (không lộ giao dịch tồn tại).
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('PAYMENT_TRANSACTION_NOT_FOUND');
  });
});
