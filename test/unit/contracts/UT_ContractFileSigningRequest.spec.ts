import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BusinessRuleError } from '../../../src/common/errors/index.js';
import { caught, pdfFile, pngFile } from '../../helpers/index.js';
import { createContractsHarness } from './contracts-harness.js';

const pending = () => createContractsHarness({ projectStatus: 'CONTRACT_PENDING' });

describe('UT_ContractFileSigningRequest', () => {
  it('UT_ContractFileSigningRequest UTCID01 - upload PDF → lưu file; lưu hash SHA-256', async () => {
    const h = pending();
    const contract = await h.addContract({}, false);
    const file = pdfFile('hop-dong.pdf');

    const result = await h.contracts.uploadUnsignedFile(contract.id, h.asStaff, file);

    const expectedHash = createHash('sha256').update(file.buffer).digest('hex');
    expect(result.unsignedFileHash).toBe(expectedHash);
    expect(result.unsignedFileName).toBe('hop-dong.pdf');
    expect(result.unsignedFileKey).toMatch(new RegExp(`^contracts/${contract.id}/unsigned-\\d+\\.pdf$`));
    expect(h.storage.has(result.unsignedFileKey!)).toBe(true);
    expect(h.repo.saveUnsignedFile).toHaveBeenCalledTimes(1);
  });

  it('UT_ContractFileSigningRequest UTCID02 - upload file không phải PDF → BusinessRuleError (code thật INVALID_PDF_FILE)', async () => {
    const h = pending();
    const contract = await h.addContract({}, false);
    const error = await caught(
      h.contracts.uploadUnsignedFile(contract.id, h.asStaff, pngFile(64, 'contract.pdf')),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    // Excel ghi INVALID_FILE_TYPE; code thật INVALID_PDF_FILE.
    expect(error.code).toBe('INVALID_PDF_FILE');
    expect(h.storage.keys()).toHaveLength(0);
  });

  it('UT_ContractFileSigningRequest UTCID03 - đã có PDF, tổng các đợt = phí; gửi ký → esign AWAITING_CUSTOMER; email customer', async () => {
    const h = pending();
    const contract = await h.addContract();
    const result = await h.signing.requestSigning(contract.id, h.asStaff);

    expect(result.esignStatus).toBe('AWAITING_CUSTOMER');
    expect(result.esignSentAt).toEqual(h.clock.now());
    expect(h.repo.saveEsign).toHaveBeenCalledTimes(1);
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(1);
  });

  it('UT_ContractFileSigningRequest UTCID04 - gửi ký khi chưa có PDF → BusinessRuleError (code thật CONTRACT_FILE_MISSING)', async () => {
    const h = pending();
    const contract = await h.addContract({}, false);
    const error = await caught(h.signing.requestSigning(contract.id, h.asStaff));
    expect(error).toBeInstanceOf(BusinessRuleError);
    // Excel ghi CONTRACT_FILE_REQUIRED; code thật CONTRACT_FILE_MISSING.
    expect(error.code).toBe('CONTRACT_FILE_MISSING');
    expect(contract.esignStatus).toBe('NOT_SENT');
    expect(h.mailer.sent).toHaveLength(0);
  });

  it('UT_ContractFileSigningRequest UTCID05 - gửi ký khi tổng các đợt = phí − 1 VND (biên) → BusinessRuleError MILESTONE_TOTAL_MISMATCH', async () => {
    const h = pending();
    const contract = await h.addContract();
    contract.milestones![3].amount = '19999999.00';
    const error = await caught(h.signing.requestSigning(contract.id, h.asStaff));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('MILESTONE_TOTAL_MISMATCH');
    expect(error.details).toMatchObject({
      totalDesignFee: '100000000.00',
      milestonesTotal: '99999999.00',
    });
    expect(contract.esignStatus).toBe('NOT_SENT');
  });

  it('UT_ContractFileSigningRequest UTCID06 - rút lại khi AWAITING_CUSTOMER → esign NOT_SENT', async () => {
    const h = pending();
    const contract = await h.addContract({ esignStatus: 'AWAITING_CUSTOMER' });
    await h.signing.withdrawSigning(contract.id, h.asStaff);
    expect(contract.esignStatus).toBe('NOT_SENT');
    expect(contract.esignSentAt).toBeNull();
    expect(h.repo.saveEsign).toHaveBeenCalledWith(contract);
  });

  it('UT_ContractFileSigningRequest UTCID07 - rút lại sau khi đã SIGNED → BusinessRuleError (code thật CONTRACT_NOT_DRAFT)', async () => {
    const h = createContractsHarness({ projectStatus: 'IN_DESIGN' });
    const contract = await h.addContract({ status: 'ACTIVE', esignStatus: 'SIGNED' });
    const error = await caught(h.signing.withdrawSigning(contract.id, h.asStaff));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('CONTRACT_NOT_DRAFT');
    expect(contract.esignStatus).toBe('SIGNED');
  });

  it('UT_ContractFileSigningRequest UTCID08 - PDF không có chỗ ký của khách → upload / gửi ký bị từ chối CONTRACT_SIGNATURE_SLOT_MISSING', async () => {
    const h = pending();
    h.pdf.signatureSlots = 0;
    const contract = await h.addContract();
    const before = contract.unsignedFileKey;

    const upload = await caught(h.contracts.uploadUnsignedFile(contract.id, h.asStaff, pdfFile()));
    expect(upload).toBeInstanceOf(BusinessRuleError);
    expect(upload.code).toBe('CONTRACT_SIGNATURE_SLOT_MISSING');
    expect(contract.unsignedFileKey).toBe(before);

    const send = await caught(h.signing.requestSigning(contract.id, h.asStaff));
    expect(send.code).toBe('CONTRACT_SIGNATURE_SLOT_MISSING');
    expect(contract.esignStatus).toBe('NOT_SENT');
  });

  it('UT_ContractFileSigningRequest UTCID09 - thay PDF sau khi customer đã ký → BusinessRuleError CONTRACT_NOT_EDITABLE', async () => {
    const h = createContractsHarness({ projectStatus: 'IN_DESIGN' });
    const contract = await h.addContract({ status: 'ACTIVE', esignStatus: 'SIGNED' });
    const error = await caught(h.contracts.uploadUnsignedFile(contract.id, h.asStaff, pdfFile()));
    expect(error.code).toBe('CONTRACT_NOT_EDITABLE');
    expect(h.repo.saveUnsignedFile).not.toHaveBeenCalled();
  });
});
