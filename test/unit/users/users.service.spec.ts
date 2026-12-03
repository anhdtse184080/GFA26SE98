import { beforeEach, describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../src/common/errors/index.js';
import { OtpService } from '../../../src/modules/otp/otp.service.js';
import { UsersRepository } from '../../../src/modules/users/users.repository.js';
import {
  type CreateAccountInput,
  UsersService,
} from '../../../src/modules/users/users.service.js';
import {
  authOf,
  caught,
  FakeClock,
  FakeMailer,
  fakeConfig,
  fakeUnitOfWork,
  makeAuthUser,
  makeUser,
  mockOf,
} from '../../helpers/index.js';

/**
 * File unit test mẫu: dựng service bằng `new` với repository mock + fake, không DB, không Nest DI.
 * Tên test bắt đầu bằng mã UT-<MÃ>-nn.
 */
describe('UsersService', () => {
  let users: ReturnType<typeof mockOf<UsersRepository>>;
  let otp: ReturnType<typeof mockOf<OtpService>>;
  let uow: ReturnType<typeof fakeUnitOfWork>;
  let clock: FakeClock;
  let mailer: FakeMailer;
  let service: UsersService;

  beforeEach(() => {
    users = mockOf(UsersRepository);
    otp = mockOf(OtpService);
    uow = fakeUnitOfWork();
    clock = new FakeClock('2026-12-01T03:00:00Z');
    mailer = new FakeMailer();
    // `save` trả lại chính entity được lưu (giống TypeORM).
    users.save.mockImplementation((u) => Promise.resolve(u));
    otp.issue.mockResolvedValue('123456');
    Object.defineProperty(otp, 'inviteTtlHours', { value: 72 });
    service = new UsersService(
      users,
      otp,
      uow,
      clock,
      mailer,
      fakeConfig(),
    );
  });

  const staffInput = (
    overrides: Partial<CreateAccountInput> = {},
  ): CreateAccountInput => ({
    email: 'staff.new@example.test',
    fullName: 'Staff Mới',
    phone: null,
    role: 'STAFF',
    designerProfile: null,
    supplierProfile: null,
    ...overrides,
  });

  it('UT-USER-01 - registerCustomer: email trống → tạo CUSTOMER INVITED, created_by null', async () => {
    const created = makeUser('CUSTOMER', { status: 'INVITED' });
    users.createIfEmailAvailable.mockResolvedValue(created);

    const result = await service.registerCustomer({
      email: 'kh@example.test',
      fullName: 'Khách',
      phone: null,
      passwordHash: 'hashed:x',
    });

    expect(result).toBe(created);
    expect(users.createIfEmailAvailable).toHaveBeenCalledWith(
      expect.objectContaining({
        roleId: 4,
        status: 'INVITED',
        createdById: null,
        email: 'kh@example.test',
      }),
    );
  });

  it('UT-USER-02 - registerCustomer: email đã có → ConflictError EMAIL_ALREADY_EXISTS', async () => {
    users.createIfEmailAvailable.mockResolvedValue(null);
    const error = await caught(
      service.registerCustomer({
        email: 'dup@example.test',
        fullName: 'Dup',
        phone: null,
        passwordHash: 'h',
      }),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('EMAIL_ALREADY_EXISTS');
  });

  it('UT-USER-03 - activate: INVITED → ACTIVE, ghi activatedAt theo Clock', async () => {
    const user = makeUser('CUSTOMER', { status: 'INVITED', activatedAt: null });
    const saved = await service.activate(user);
    expect(saved.status).toBe('ACTIVE');
    expect(saved.activatedAt).toEqual(clock.now());
    expect(users.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ACTIVE' }),
    );
  });

  it('UT-USER-04 - activate: đã ACTIVE → BusinessRuleError INVALID_USER_STATUS_TRANSITION', async () => {
    const error = await caught(service.activate(makeUser('CUSTOMER')));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_USER_STATUS_TRANSITION');
    expect(users.save).not.toHaveBeenCalled();
  });

  it('UT-USER-05 - createAccount: role CUSTOMER → ROLE_NOT_ALLOWED', async () => {
    const error = await caught(
      service.createAccount(
        staffInput({ role: 'CUSTOMER' }),
        makeAuthUser('ADMIN'),
      ),
    );
    expect(error.code).toBe('ROLE_NOT_ALLOWED');
    expect(uow.runs).toBe(0);
  });

  it('UT-USER-06 - createAccount: DESIGNER thiếu designerProfile → DESIGNER_PROFILE_REQUIRED', async () => {
    const error = await caught(
      service.createAccount(
        staffInput({ role: 'DESIGNER' }),
        makeAuthUser('ADMIN'),
      ),
    );
    expect(error.code).toBe('DESIGNER_PROFILE_REQUIRED');
  });

  it('UT-USER-07 - createAccount: STAFF hợp lệ → tạo INVITED, created_by = Admin, gửi email mời sau commit', async () => {
    const admin = makeAuthUser('ADMIN');
    const created = makeUser('STAFF', {
      status: 'INVITED',
      passwordHash: null,
      email: 'staff.new@example.test',
    });
    users.createIfEmailAvailable.mockResolvedValue(created);
    users.findByIdWithProfiles.mockResolvedValue(created);

    const result = await service.createAccount(staffInput(), admin);

    expect(result).toBe(created);
    expect(users.createIfEmailAvailable).toHaveBeenCalledWith(
      expect.objectContaining({
        roleId: 2,
        passwordHash: null,
        status: 'INVITED',
        createdById: admin.id,
      }),
    );
    expect(uow.runs).toBe(1);
    expect(otp.issue).toHaveBeenCalledWith(created.id, 'ACCOUNT_ACTIVATION', {
      invitation: true,
    });
    expect(mailer.sentTo('staff.new@example.test')).toHaveLength(1);
  });

  it('UT-USER-08 - createAccount: gửi email lỗi → vẫn trả user đã tạo', async () => {
    const created = makeUser('STAFF', { status: 'INVITED', passwordHash: null });
    users.createIfEmailAvailable.mockResolvedValue(created);
    users.findByIdWithProfiles.mockResolvedValue(created);
    mailer.failNext();

    await expect(
      service.createAccount(staffInput(), makeAuthUser('ADMIN')),
    ).resolves.toBe(created);
    expect(mailer.sent).toHaveLength(0);
  });

  it('UT-USER-09 - changeStatus: tự khóa chính mình → ForbiddenError CANNOT_CHANGE_OWN_STATUS', async () => {
    const admin = makeAuthUser('ADMIN');
    const error = await caught(service.changeStatus(admin.id, 'LOCK', admin));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('CANNOT_CHANGE_OWN_STATUS');
  });

  it('UT-USER-10 - changeStatus: id không tồn tại → NotFoundError USER_NOT_FOUND', async () => {
    users.findById.mockResolvedValue(null);
    const error = await caught(
      service.changeStatus('missing', 'LOCK', makeAuthUser('ADMIN')),
    );
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('USER_NOT_FOUND');
  });

  it('UT-USER-11 - changeStatus: khóa Admin ACTIVE cuối cùng (biên = 1) → LAST_ACTIVE_ADMIN', async () => {
    const target = makeUser('ADMIN');
    users.findById.mockResolvedValue(target);
    users.countActiveAdminsForUpdate.mockResolvedValue(1);
    const error = await caught(
      service.changeStatus(target.id, 'LOCK', makeAuthUser('ADMIN')),
    );
    expect(error.code).toBe('LAST_ACTIVE_ADMIN');
    expect(users.save).not.toHaveBeenCalled();
  });

  it('UT-USER-12 - changeStatus: khóa Admin khi còn 2 Admin ACTIVE (biên = 2) → LOCKED, thu hồi phiên', async () => {
    const target = makeUser('ADMIN', {
      sessionId: 'sid',
      refreshTokenHash: 'h',
    });
    users.findById.mockResolvedValue(target);
    users.countActiveAdminsForUpdate.mockResolvedValue(2);

    const saved = await service.changeStatus(
      target.id,
      'LOCK',
      makeAuthUser('ADMIN'),
    );

    expect(saved.status).toBe('LOCKED');
    expect(users.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'LOCKED',
        sessionId: null,
        refreshTokenHash: null,
      }),
    );
  });

  it('UT-USER-13 - getAssignableDesigner: designer isAvailable = false → DESIGNER_NOT_AVAILABLE', async () => {
    const designer = makeUser('DESIGNER');
    designer.designerProfile!.isAvailable = false;
    users.findByIdWithProfiles.mockResolvedValue(designer);
    const error = await caught(service.getAssignableDesigner(designer.id));
    expect(error.code).toBe('DESIGNER_NOT_AVAILABLE');
  });

  it('UT-USER-14 - findInvitableCustomerByEmail: customer do Admin tạo → USER_NOT_FOUND', async () => {
    const customer = makeUser('CUSTOMER', {
      createdById: authOf(makeUser('ADMIN')).id,
    });
    users.findByEmail.mockResolvedValue(customer);
    const error = await caught(
      service.findInvitableCustomerByEmail(customer.email),
    );
    expect(error.code).toBe('USER_NOT_FOUND');
  });
});
