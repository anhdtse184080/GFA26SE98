import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ServiceUnavailableError,
} from '../../../src/common/errors/index.js';
import { caught } from '../../helpers/index.js';
import { createPaymentsHarness } from './payments-harness.js';

describe('UT_CreatePaymentLink', () => {
  it('UT_CreatePaymentLink UTCID01 - đợt INVOICED, customer của dự án → lưu giao dịch PENDING; trả checkoutUrl và qrCode', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'INVOICED';

    const result = await h.payments.createPayment(deposit.id, h.asCustomer);

    expect(result.transaction).toMatchObject({
      milestoneId: deposit.id,
      status: 'PENDING',
      amount: '30000000.00',
      payerId: h.customer.id,
      gateway: 'PAYOS',
    });
    const orderCode = Number(result.transaction.gatewayTxnRef);
    expect(result.checkoutUrl).toBe(`https://pay.example.test/checkout/${orderCode}`);
    expect(result.qrCode).toBe(`QR-${orderCode}`);
    expect(result.expiresAt).toEqual(new Date(h.clock.now().getTime() + 15 * 60_000));
    expect(h.gateway.links[0]).toMatchObject({ orderCode, amount: 30_000_000 });
  });

  it('UT_CreatePaymentLink UTCID02 - đợt OVERDUE → lưu giao dịch PENDING', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'OVERDUE';
    const result = await h.payments.createPayment(deposit.id, h.asCustomer);
    expect(result.transaction.status).toBe('PENDING');
    expect(h.txStore.size).toBe(1);
  });

  it('UT_CreatePaymentLink UTCID03 - đợt PENDING (chưa phát hành) → BusinessRuleError MILESTONE_NOT_PAYABLE', async () => {
    const h = await createPaymentsHarness();
    const error = await caught(h.payments.createPayment(h.milestone('LAYOUT_2D').id, h.asCustomer));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('MILESTONE_NOT_PAYABLE');
    expect(h.gateway.links).toHaveLength(0);
  });

  it('UT_CreatePaymentLink UTCID04 - đợt PAID → BusinessRuleError MILESTONE_NOT_PAYABLE', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'PAID';
    const error = await caught(h.payments.createPayment(deposit.id, h.asCustomer));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('MILESTONE_NOT_PAYABLE');
    expect(h.txStore.size).toBe(0);
  });

  it('UT_CreatePaymentLink UTCID05 - đã có giao dịch PENDING cũ → đối soát giao dịch cũ và hủy link cũ', async () => {
    const h = await createPaymentsHarness();
    const deposit = h.milestone('DEPOSIT');
    deposit.status = 'INVOICED';
    const old = h.addPendingTransaction(deposit, 1_000_001);

    const result = await h.payments.createPayment(deposit.id, h.asCustomer);

    expect(h.gateway.cancelled).toEqual([
      { orderCode: 1_000_001, reason: 'Thay bằng link thanh toán mới' },
    ]);
    expect(old.status).toBe('FAILED');
    expect(old.note).toBe('Thay bằng link thanh toán mới');
    expect(result.transaction.id).not.toBe(old.id);
    expect(result.transaction.status).toBe('PENDING');
  });

  it('UT_CreatePaymentLink UTCID06 - PayOS chưa cấu hình → ServiceUnavailableError PAYMENT_GATEWAY_NOT_CONFIGURED', async () => {
    const h = await createPaymentsHarness();
    h.milestone('DEPOSIT').status = 'INVOICED';
    h.gateway.configured = false;
    const error = await caught(h.payments.createPayment(h.milestone('DEPOSIT').id, h.asCustomer));
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(error.code).toBe('PAYMENT_GATEWAY_NOT_CONFIGURED');
    expect(h.txStore.size).toBe(0);
  });

  it('UT_CreatePaymentLink UTCID07 - PayOS trả lỗi → ServiceUnavailableError PAYMENT_GATEWAY_ERROR', async () => {
    const h = await createPaymentsHarness();
    h.milestone('DEPOSIT').status = 'INVOICED';
    h.gateway.failing = true;
    const error = await caught(h.payments.createPayment(h.milestone('DEPOSIT').id, h.asCustomer));
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(error.code).toBe('PAYMENT_GATEWAY_ERROR');
    // Giao dịch vừa tạo được đóng FAILED, đợt vẫn chờ thanh toán.
    const [tx] = [...h.txStore.values()];
    expect(tx.status).toBe('FAILED');
    expect(h.milestone('DEPOSIT').status).toBe('INVOICED');
  });
});
