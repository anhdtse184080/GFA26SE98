import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  NotFoundError,
} from '../../../src/common/errors/index.js';
import { CreateProjectDto } from '../../../src/modules/projects/dto/projects.dto.js';
import type { CreateProjectInput } from '../../../src/modules/projects/projects.service.js';
import {
  authOf,
  caught,
  makeProject,
  makeUser,
  validateBody,
} from '../../helpers/index.js';
import { createProjectsHarness } from './projects-harness.js';

const CUSTOMER_EMAIL = 'kh.active@example.test';

function setup(customerOverrides = {}) {
  const staff = makeUser('STAFF');
  const customer = makeUser('CUSTOMER', {
    email: CUSTOMER_EMAIL,
    ...customerOverrides,
  });
  const h = createProjectsHarness({ users: [staff, customer] });
  h.projectsRepo.createIfCodeAvailable.mockImplementation((input) => {
    const project = makeProject('DRAFT', { ...input, designerId: null });
    h.projectStore.set(project.id, project);
    return Promise.resolve(project);
  });
  return { h, staff, customer, actor: authOf(staff) };
}

const input = (
  overrides: Partial<CreateProjectInput> = {},
): CreateProjectInput => ({
  customerEmail: CUSTOMER_EMAIL,
  title: 'Căn hộ Vinhomes',
  description: null,
  householdSize: 3,
  preferredStyleId: null,
  budgetMin: '400000000',
  budgetMax: '500000000',
  budgetTolerancePercent: null,
  ...overrides,
});

describe('UT_CreateProject', () => {
  it('UT_CreateProject UTCID01 - STAFF, email customer ACTIVE, budget_min ≤ budget_max → dự án DRAFT, chưa có căn, Staff phụ trách = người gọi', async () => {
    const { h, customer, actor } = setup();
    const project = await h.projects.create(actor, input());

    expect(project).toMatchObject({
      status: 'DRAFT',
      apartmentId: null,
      staffId: actor.id,
      customerId: customer.id,
    });
    expect(h.projectsRepo.createIfCodeAvailable).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'DRAFT',
        apartmentId: null,
        staffId: actor.id,
        customerId: customer.id,
        budgetMin: '400000000',
        budgetMax: '500000000',
        budgetTolerancePercent: '10',
        code: expect.stringMatching(/^PRJ-261201-[A-Z2-9]{4}$/),
      }),
    );
  });

  it('UT_CreateProject UTCID02 - email customer không tồn tại → NotFoundError USER_NOT_FOUND', async () => {
    const { h, actor } = setup();
    const error = await caught(
      h.projects.create(actor, input({ customerEmail: 'none@example.test' })),
    );
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('USER_NOT_FOUND');
    expect(h.projectsRepo.createIfCodeAvailable).not.toHaveBeenCalled();
  });

  it('UT_CreateProject UTCID03 - email thuộc customer INVITED → BusinessRuleError (code thật USER_NOT_ACTIVE)', async () => {
    const { h, actor } = setup({ status: 'INVITED' });
    const error = await caught(h.projects.create(actor, input()));
    expect(error).toBeInstanceOf(BusinessRuleError);
    // Excel ghi CUSTOMER_NOT_ACTIVE; code thật USER_NOT_ACTIVE.
    expect(error.code).toBe('USER_NOT_ACTIVE');
  });

  it('UT_CreateProject UTCID04 - email thuộc DESIGNER → lỗi "không phải customer" (code thật NotFoundError USER_NOT_FOUND)', async () => {
    const designer = makeUser('DESIGNER', { email: 'ds@example.test' });
    const { h, actor } = setup();
    h.userStore.set(designer.id, designer);
    const error = await caught(
      h.projects.create(actor, input({ customerEmail: 'ds@example.test' })),
    );
    // Excel ghi BusinessRuleError; code thật coi như không tìm thấy customer (404 USER_NOT_FOUND).
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('USER_NOT_FOUND');
  });

  it('UT_CreateProject UTCID05 - budget_min = budget_max (biên) → dự án DRAFT', async () => {
    const { h, actor } = setup();
    const project = await h.projects.create(
      actor,
      input({ budgetMin: '450000000', budgetMax: '450000000' }),
    );
    expect(project.status).toBe('DRAFT');
    expect(project.budgetMin).toBe('450000000');
    expect(project.budgetMax).toBe('450000000');
  });

  it('UT_CreateProject UTCID06 - budget_min > budget_max → bị chặn (code thật: DTO cho qua, service ném BusinessRuleError INVALID_BUDGET_RANGE 422)', async () => {
    const body = {
      customerEmail: CUSTOMER_EMAIL,
      title: 'Dự án',
      budgetMin: '500000001',
      budgetMax: '500000000',
    };
    // Excel mong đợi 400 ở validation; DTO chỉ kiểm định dạng tiền nên vẫn hợp lệ.
    expect((await validateBody(CreateProjectDto, body)).ok).toBe(true);
    const { h, actor } = setup();
    const error = await caught(
      h.projects.create(
        actor,
        input({ budgetMin: '500000001', budgetMax: '500000000' }),
      ),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_BUDGET_RANGE');
    expect(h.projectsRepo.createIfCodeAvailable).not.toHaveBeenCalled();
  });
});
