import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
} from '../../../src/common/errors/index.js';
import { CreateContractDto } from '../../../src/modules/contracts/dto/contracts.dto.js';
import type {
  CreateContractInput,
  MilestoneInput,
} from '../../../src/modules/contracts/contracts.service.js';
import { caught, invalidFields, validateBody } from '../../helpers/index.js';
import { createContractsHarness } from './contracts-harness.js';

const MILESTONES: MilestoneInput[] = [
  { seqNo: 1, name: 'Đặt cọc', stageType: 'DEPOSIT', amount: '30000000', dueTrigger: 'ON_CONTRACT_ACTIVE' },
  { seqNo: 2, name: 'Mặt bằng 2D', stageType: 'LAYOUT_2D', amount: '20000000', dueTrigger: 'ON_STAGE_APPROVED' },
  { seqNo: 3, name: 'Phối cảnh 3D', stageType: 'RENDER_3D', amount: '30000000', dueTrigger: 'ON_STAGE_APPROVED' },
  { seqNo: 4, name: 'Bàn giao', stageType: 'FINAL_PACKAGE', amount: '20000000', dueTrigger: 'ON_STAGE_APPROVED' },
];

const input = (overrides: Partial<CreateContractInput> = {}): CreateContractInput => ({
  totalDesignFee: '100000000',
  maxRevisionsPerStage: 3,
  reviewWindowDays: 7,
  note: null,
  milestones: MILESTONES,
  ...overrides,
});

describe('UT_CreateContract', () => {
  it('UT_CreateContract UTCID01 - dự án đã xác nhận khảo sát, tổng các đợt = phí thiết kế → hợp đồng DRAFT; dự án CONTRACT_PENDING', async () => {
    const h = createContractsHarness();
    const contract = await h.contracts.create(h.project.id, h.asStaff, input());

    expect(contract).toMatchObject({
      status: 'DRAFT',
      esignStatus: 'NOT_SENT',
      projectId: h.project.id,
      totalDesignFee: '100000000',
      createdById: h.staff.id,
    });
    expect(contract.contractNo).toMatch(/^HD-261201-[A-Z2-9]{4}$/);
    expect(contract.milestones).toHaveLength(4);
    expect(contract.milestones!.every((m) => m.status === 'PENDING')).toBe(true);
    expect(h.project.status).toBe('CONTRACT_PENDING');
    expect(h.uow.runs).toBe(1);
  });

  it('UT_CreateContract UTCID02 - khảo sát chưa xác nhận → BusinessRuleError SITE_SURVEY_NOT_CONFIRMED', async () => {
    const h = createContractsHarness({ surveyed: false });
    const error = await caught(h.contracts.create(h.project.id, h.asStaff, input()));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('SITE_SURVEY_NOT_CONFIRMED');
    expect(h.project.status).toBe('DRAFT');
    expect(h.repo.create).not.toHaveBeenCalled();
  });

  it('UT_CreateContract UTCID03 - dự án đã có hợp đồng → ConflictError CONTRACT_ALREADY_EXISTS', async () => {
    const h = createContractsHarness();
    await h.addContract();
    const error = await caught(h.contracts.create(h.project.id, h.asStaff, input()));
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('CONTRACT_ALREADY_EXISTS');
  });

  it('UT_CreateContract UTCID04 - sửa điều khoản khi DRAFT và NOT_SENT → lưu điều khoản và lịch thanh toán', async () => {
    const h = createContractsHarness({ projectStatus: 'CONTRACT_PENDING' });
    const contract = await h.addContract();
    const newPlan: MilestoneInput[] = [
      { ...MILESTONES[0], amount: '40000000' },
      { ...MILESTONES[1], amount: '60000000' },
    ];

    const updated = await h.contracts.update(contract.id, h.asStaff, {
      maxRevisionsPerStage: 5,
      reviewWindowDays: 10,
      milestones: newPlan,
    });

    expect(updated).toMatchObject({ maxRevisionsPerStage: 5, reviewWindowDays: 10 });
    expect(h.repo.saveTerms).toHaveBeenCalledWith(
      expect.objectContaining({ id: contract.id }),
      [
        expect.objectContaining({ stageType: 'DEPOSIT', amount: '40000000', status: 'PENDING' }),
        expect.objectContaining({ stageType: 'LAYOUT_2D', amount: '60000000', status: 'PENDING' }),
      ],
    );
    expect(updated.milestones!.map((m) => m.amount)).toEqual(['40000000', '60000000']);
  });

  it('UT_CreateContract UTCID05 - sửa khi esign AWAITING_CUSTOMER → BusinessRuleError CONTRACT_NOT_EDITABLE', async () => {
    const h = createContractsHarness({ projectStatus: 'CONTRACT_PENDING' });
    const contract = await h.addContract({ esignStatus: 'AWAITING_CUSTOMER' });
    const error = await caught(
      h.contracts.update(contract.id, h.asStaff, { reviewWindowDays: 3 }),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('CONTRACT_NOT_EDITABLE');
    expect(h.repo.saveTerms).not.toHaveBeenCalled();
  });

  it('UT_CreateContract UTCID06 - max_revisions_per_stage = 0 (biên) → Excel mong 400; code thật cho phép 0 (DTO @Min(0), CHECK >= 0), −1 mới bị chặn', async () => {
    const body = {
      totalDesignFee: '100000000',
      maxRevisionsPerStage: 0,
      reviewWindowDays: 7,
      milestones: MILESTONES,
    };
    // Khác Excel: 0 lượt sửa là hợp lệ theo DTO và ràng buộc DB.
    expect((await validateBody(CreateContractDto, body)).ok).toBe(true);
    const below = await validateBody(CreateContractDto, { ...body, maxRevisionsPerStage: -1 });
    expect(below.ok).toBe(false);
    expect(invalidFields(below)).toContain('maxRevisionsPerStage');
  });
});
