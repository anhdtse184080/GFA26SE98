import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
} from '../../../src/common/errors/index.js';
import { ListUsersQueryDto } from '../../../src/modules/users/dto/users.dto.js';
import type { CreateAccountInput } from '../../../src/modules/users/users.service.js';
import {
  caught,
  makeAuthUser,
  makeDesignerProfile,
  makeUser,
  validateQuery,
} from '../../helpers/index.js';
import { createUsersHarness } from './users-harness.js';

const designerInput = (
  overrides: Partial<CreateAccountInput> = {},
): CreateAccountInput => ({
  email: 'designer.new@example.test',
  fullName: 'Designer Mới',
  phone: null,
  role: 'DESIGNER',
  designerProfile: {
    employeeCode: 'DS0100',
    title: 'KTS',
    specialization: 'Japandi',
    yearsOfExperience: 4,
    bio: null,
  } as CreateAccountInput['designerProfile'],
  supplierProfile: null,
  ...overrides,
});

describe('UT_AdminUsers', () => {
  it('UT_AdminUsers UTCID01 - Admin tạo DESIGNER kèm profile, email chưa dùng → user INVITED + designer_profile, gửi email mời', async () => {
    const h = createUsersHarness();
    const admin = makeAuthUser('ADMIN');
    h.repo.createDesignerProfileIfCodeAvailable.mockImplementation((p) =>
      Promise.resolve(makeDesignerProfile(p as never)),
    );

    const user = await h.service.createAccount(designerInput(), admin);

    expect(user).toMatchObject({
      roleId: 3,
      status: 'INVITED',
      passwordHash: null,
      createdById: admin.id,
    });
    expect(h.repo.createDesignerProfileIfCodeAvailable).toHaveBeenCalledWith(
      expect.objectContaining({ userId: user.id, employeeCode: 'DS0100' }),
    );
    expect(h.mailer.sentTo('designer.new@example.test')).toHaveLength(1);
    expect(h.otpRepo.rows[0]).toMatchObject({
      userId: user.id,
      purpose: 'ACCOUNT_ACTIVATION',
    });
  });

  it('UT_AdminUsers UTCID02 - tạo tài khoản role CUSTOMER hoặc ADMIN → BusinessRuleError (code thật ROLE_NOT_ALLOWED)', async () => {
    const h = createUsersHarness();
    for (const role of ['CUSTOMER', 'ADMIN'] as const) {
      const error = await caught(
        h.service.createAccount(
          designerInput({ role, designerProfile: null }),
          makeAuthUser('ADMIN'),
        ),
      );
      expect(error).toBeInstanceOf(BusinessRuleError);
      // Excel ghi INVALID_ROLE; code thật ROLE_NOT_ALLOWED.
      expect(error.code).toBe('ROLE_NOT_ALLOWED');
    }
    expect(h.repo.createIfEmailAvailable).not.toHaveBeenCalled();
  });

  it('UT_AdminUsers UTCID03 - email đã dùng → ConflictError EMAIL_ALREADY_EXISTS', async () => {
    const h = createUsersHarness([
      makeUser('STAFF', { email: 'designer.new@example.test' }),
    ]);
    const error = await caught(
      h.service.createAccount(designerInput(), makeAuthUser('ADMIN')),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('EMAIL_ALREADY_EXISTS');
    expect(h.mailer.sent).toHaveLength(0);
  });

  it('UT_AdminUsers UTCID04 - Admin khóa user ACTIVE → LOCKED, thu hồi phiên', async () => {
    const target = makeUser('STAFF', { sessionId: 'sid', refreshTokenHash: 'h' });
    const h = createUsersHarness([target]);
    const saved = await h.service.changeStatus(
      target.id,
      'LOCK',
      makeAuthUser('ADMIN'),
    );
    expect(saved).toMatchObject({
      status: 'LOCKED',
      sessionId: null,
      refreshTokenHash: null,
    });
    expect(h.repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: target.id, status: 'LOCKED' }),
    );
  });

  it('UT_AdminUsers UTCID05 - Admin mở khóa user LOCKED → ACTIVE', async () => {
    const target = makeUser('SUPPLIER', { status: 'LOCKED' });
    const h = createUsersHarness([target]);
    const saved = await h.service.changeStatus(
      target.id,
      'UNLOCK',
      makeAuthUser('ADMIN'),
    );
    expect(saved.status).toBe('ACTIVE');
  });

  it('UT_AdminUsers UTCID06 - gửi lại lời mời cho user ACTIVE → BusinessRuleError (code thật INVITATION_NOT_PENDING)', async () => {
    const target = makeUser('STAFF');
    const h = createUsersHarness([target]);
    const error = await caught(h.service.resendInvite(target.id));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVITATION_NOT_PENDING');
    expect(h.mailer.sent).toHaveLength(0);
  });

  it('UT_AdminUsers UTCID07 - danh sách theo role, status, q, page=1, limit=20 → Paginated kèm total', async () => {
    const h = createUsersHarness();
    const query = await validateQuery(ListUsersQueryDto, {
      role: 'DESIGNER',
      status: 'ACTIVE',
      q: 'anh',
      page: '1',
      limit: '20',
    });
    expect(query.ok).toBe(true);
    const q = (query as { value: ListUsersQueryDto }).value;
    const items = [makeUser('DESIGNER'), makeUser('DESIGNER')];
    h.repo.search.mockResolvedValue({ items, page: 1, limit: 20, total: 2 });

    const page = await h.service.list({
      page: q.page,
      limit: q.limit,
      role: q.role,
      status: q.status,
      keyword: q.q,
    });

    expect(page).toEqual({ items, page: 1, limit: 20, total: 2 });
    expect(h.repo.search).toHaveBeenCalledWith(
      { roleId: 3, status: 'ACTIVE', keyword: 'anh' },
      { page: 1, limit: 20 },
    );
  });

  it('UT_AdminUsers UTCID08 - đặt designer không nhận dự án → designer_profiles.is_available = false', async () => {
    const designer = makeUser('DESIGNER');
    const h = createUsersHarness([designer]);
    h.repo.saveDesignerProfileIfCodeAvailable.mockImplementation((p) =>
      Promise.resolve(p),
    );
    const result = await h.service.setDesignerAvailability(designer.id, false);
    expect(result.designerProfile!.isAvailable).toBe(false);
    expect(h.repo.saveDesignerProfileIfCodeAvailable).toHaveBeenCalledWith(
      expect.objectContaining({ userId: designer.designerProfile!.userId, isAvailable: false }),
    );
  });
});
