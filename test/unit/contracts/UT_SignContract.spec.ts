import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  BusinessRuleError,
  NotFoundError,
} from '../../../src/common/errors/index.js';
import { authOf, caught, makeUser } from '../../helpers/index.js';
import { createContractsHarness } from './contracts-harness.js';

const CLIENT = { ipAddress: '203.0.113.5', userAgent: 'vitest' };

const input = (h: { customer: { fullName: string } }, otp: string) => ({ otp, signerName: h.customer.fullName });

async function awaiting() {
  const h = createContractsHarness({ projectStatus: 'CONTRACT_PENDING' });
  const contract = await h.addContract({ esignStatus: 'AWAITING_CUSTOMER' });
  const code = await h.otp.issue(h.customer.id, 'CONTRACT_SIGNING', { scope: contract.id });
  return { h, contract, code };
}

describe('UT_SignContract', () => {
  it('UT_SignContract UTCID01 - AWAITING_CUSTOMER, customer của dự án, OTP đúng, hash file không đổi → lưu PDF đã ký có trang chứng nhận; hợp đồng ACTIVE, esign SIGNED; đợt DEPOSIT INVOICED', async () => {
    const { h, contract, code } = await awaiting();

    const result = await h.signing.sign(contract.id, h.asCustomer, input(h, code), CLIENT);

    expect(result).toMatchObject({
      status: 'ACTIVE',
      esignStatus: 'SIGNED',
      activatedAt: h.clock.now(),
      signedDate: '2026-12-01',
    });
    expect(result.signedFileKey).toMatch(new RegExp(`^contracts/${contract.id}/signed-\\d+\\.pdf$`));
    const signedPdf = h.storage.files.get(result.signedFileKey!)!.data.toString();
    expect(signedPdf).toContain(`%SIGNED ${contract.contractNo}`);
    expect(h.pdf.signedWith[0]).toMatchObject({ signerEmail: h.customer.email });
    // IP, hash chỉ lưu làm bằng chứng trong DB, không in ra PDF.
    expect(h.pdf.signedWith[0]).not.toHaveProperty('ipAddress');
    expect(h.pdf.signedWith[0]).not.toHaveProperty('documentHash');
    const deposit = result.milestones!.find((m) => m.stageType === 'DEPOSIT')!;
    expect(deposit.status).toBe('INVOICED');
    expect(deposit.dueDate).toBe('2026-12-08'); // now + PAYMENT_DUE_DAYS (7), giờ VN
    expect(result.milestones!.filter((m) => m.status === 'INVOICED')).toHaveLength(1);
    expect(h.repo.insertSignature).toHaveBeenCalledWith(
      expect.objectContaining({
        contractId: contract.id,
        signerId: h.customer.id,
        documentHash: contract.unsignedFileHash,
        ipAddress: '203.0.113.5',
      }),
    );
    expect(h.mailer.sentTo(h.staff.email)).toHaveLength(1);
  });

  it('UT_SignContract UTCID02 - OTP sai → BusinessRuleError (code thật OTP_INVALID); hợp đồng không đổi', async () => {
    const { h, contract, code } = await awaiting();
    const wrong = code === '000000' ? '111111' : '000000';
    const error = await caught(h.signing.sign(contract.id, h.asCustomer, input(h, wrong), CLIENT));
    expect(error).toBeInstanceOf(BusinessRuleError);
    // Excel ghi INVALID_OTP; code thật OTP_INVALID.
    expect(error.code).toBe('OTP_INVALID');
    expect(contract).toMatchObject({ status: 'DRAFT', esignStatus: 'AWAITING_CUSTOMER', signedFileKey: null });
    expect(h.pdf.signedWith).toHaveLength(0);
  });

  it('UT_SignContract UTCID03 - OTP hết hạn → BusinessRuleError OTP_EXPIRED', async () => {
    const { h, contract, code } = await awaiting();
    h.clock.advanceMinutes(16); // TTL 15 phút
    const error = await caught(h.signing.sign(contract.id, h.asCustomer, input(h, code), CLIENT));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('OTP_EXPIRED');
    expect(contract.status).toBe('DRAFT');
  });

  it('UT_SignContract UTCID04 - file đã đổi kể từ lúc gửi ký → BusinessRuleError (code thật CONTRACT_FILE_TAMPERED)', async () => {
    const { h, contract, code } = await awaiting();
    await h.storage.save(contract.unsignedFileKey!, Buffer.from('%PDF-1.4 sửa lén'), 'application/pdf');
    const error = await caught(h.signing.sign(contract.id, h.asCustomer, input(h, code), CLIENT));
    expect(error).toBeInstanceOf(BusinessRuleError);
    // Excel ghi FILE_HASH_MISMATCH; code thật CONTRACT_FILE_TAMPERED.
    expect(error.code).toBe('CONTRACT_FILE_TAMPERED');
    expect(contract.esignStatus).toBe('AWAITING_CUSTOMER');
    expect(h.pdf.signedWith).toHaveLength(0);
  });

  it('UT_SignContract UTCID05 - người gọi không phải customer của dự án → bị chặn (code thật NotFoundError CONTRACT_NOT_FOUND)', async () => {
    const { h, contract } = await awaiting();
    const other = makeUser('CUSTOMER');
    h.userStore.set(other.id, other);
    const error = await caught(h.signing.sign(contract.id, authOf(other), input(h, '123456'), CLIENT));
    // Excel ghi ForbiddenError; code thật trả 404 (không lộ hợp đồng tồn tại).
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('CONTRACT_NOT_FOUND');
  });

  it('UT_SignContract UTCID06 - esign NOT_SENT → bị chặn (code thật NotFoundError CONTRACT_NOT_FOUND với customer)', async () => {
    const h = createContractsHarness({ projectStatus: 'CONTRACT_PENDING' });
    const contract = await h.addContract({ esignStatus: 'NOT_SENT' });
    const error = await caught(h.signing.sign(contract.id, h.asCustomer, input(h, '123456'), CLIENT));
    // Excel ghi BusinessRuleError; customer chưa thấy hợp đồng NOT_SENT → 404 CONTRACT_NOT_FOUND.
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('CONTRACT_NOT_FOUND');
    expect(contract.esignStatus).toBe('NOT_SENT');
  });

  it('UT_SignContract UTCID07 - trình sinh PDF lỗi → không ghi gì; hợp đồng vẫn DRAFT', async () => {
    const { h, contract, code } = await awaiting();
    vi.spyOn(h.pdf, 'renderSignedContract').mockRejectedValue(new Error('pdf-lib lỗi'));

    const error = await caught(h.signing.sign(contract.id, h.asCustomer, input(h, code), CLIENT));

    expect(error.message).toBe('pdf-lib lỗi');
    // Code thật sinh PDF trước transaction (ARCHITECTURE §5) nên transaction không mở; kết quả như rollback.
    expect(h.uow.runs).toBe(1); // chỉ lần issue OTP
    expect(contract).toMatchObject({ status: 'DRAFT', esignStatus: 'AWAITING_CUSTOMER', signedFileKey: null });
    expect(contract.milestones!.every((m) => m.status === 'PENDING')).toBe(true);
    expect(h.storage.keys().filter((k) => k.includes('/signed-'))).toHaveLength(0);
    expect(h.repo.insertSignature).not.toHaveBeenCalled();
  });

  it('UT_SignContract UTCID08 - họ tên không khớp tài khoản → BusinessRuleError SIGNER_NAME_MISMATCH, OTP vẫn dùng được', async () => {
    const { h, contract, code } = await awaiting();
    const error = await caught(
      h.signing.sign(contract.id, h.asCustomer, { otp: code, signerName: 'Người Khác' }, CLIENT),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('SIGNER_NAME_MISMATCH');
    expect(contract.esignStatus).toBe('AWAITING_CUSTOMER');

    // Khác hoa thường, thừa khoảng trắng, dấu tổ hợp vẫn khớp.
    const typed = `  ${h.customer.fullName.toUpperCase().replace(/ /g, '  ').normalize('NFD')} `;
    const result = await h.signing.sign(contract.id, h.asCustomer, { otp: code, signerName: typed }, CLIENT);
    expect(result.esignStatus).toBe('SIGNED');
  });

  it('UT_SignContract UTCID09 - lưu SHA-256 file đã ký, gửi cho customer; file trong kho bị thay → tải về bị chặn CONTRACT_FILE_TAMPERED', async () => {
    const { h, contract, code } = await awaiting();
    const result = await h.signing.sign(contract.id, h.asCustomer, input(h, code), CLIENT);
    const signed = h.storage.files.get(result.signedFileKey!)!.data;
    expect(result.signedFileHash).toBe(createHash('sha256').update(signed).digest('hex'));
    expect(h.mailer.sentTo(h.customer.email).some((m) => m.text.includes(result.signedFileHash!))).toBe(true);

    const file = await h.contracts.downloadFile(contract.id, h.asCustomer);
    expect(file.data.equals(signed)).toBe(true);

    await h.storage.save(result.signedFileKey!, Buffer.from('%PDF-1.4 sửa lén'), 'application/pdf');
    const error = await caught(h.contracts.downloadFile(contract.id, h.asCustomer));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('CONTRACT_FILE_TAMPERED');
  });
});
