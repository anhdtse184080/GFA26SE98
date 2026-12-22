import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import { seedCredentials } from '../../helpers/e2e/database.js';
import { as, bearer, st, userId } from '../../helpers/e2e/flows.js';

/** FE-01 (tiếp): xác thực email, phiên đăng nhập, quên / đổi mật khẩu, quản trị tài khoản. */
describe('Auth & Users API (FE-01)', () => {
  let ctx: E2eContext;
  const PASSWORD = 'Strong@12345';

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const register = (email: string) =>
    ctx
      .http()
      .post('/auth/register')
      .send({ email, password: PASSWORD, fullName: 'Khách Kiểm Thử' });

  it('IT-FE01-20 - mật khẩu tiếng Việt quá 72 byte → 400 (bcrypt chỉ dùng 72 byte đầu); đúng 72 byte → 201', async () => {
    // 'ă' chiếm 2 byte UTF-8: 38 × 2 + 4 = 80 byte dù chỉ 42 ký tự (dưới giới hạn 72 ký tự cũ).
    const tooLong = `${'ă'.repeat(38)}AAA1`;
    const res = await ctx
      .http()
      .post('/auth/register')
      .send({ email: 'long-pass@e2e.test', password: tooLong, fullName: 'Khách Mật Khẩu Dài' })
      .expect(st(400));
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.details.fields.map((f: { field: string }) => f.field)).toContain('password');
    // Biên: 34 × 2 + 4 = 72 byte → hợp lệ.
    await ctx
      .http()
      .post('/auth/register')
      .send({ email: 'edge-pass@e2e.test', password: `${'ă'.repeat(34)}Ab12`, fullName: 'Khách Biên' })
      .expect(st(201));
  });

  it('IT-FE01-07 - xác thực email bằng OTP đúng → 200, tài khoản ACTIVE, đăng nhập được', async () => {
    const email = 'verify-ok@e2e.test';
    await register(email).expect(st(201));
    const otp = ctx.fakes.mailer.lastOtpFor(email);
    await ctx.http().post('/auth/verify-email').send({ email, otp }).expect(st(200));
    const [row] = await ctx.db.query('SELECT status FROM users WHERE email = $1', [email]);
    expect(row.status).toBe('ACTIVE');
    await ctx.http().post('/auth/login').send({ email, password: PASSWORD }).expect(st(200));
  });

  it('IT-FE01-08 - xác thực email sai OTP → 422 OTP_INVALID, còn số lượt thử', async () => {
    const email = 'verify-bad@e2e.test';
    await register(email).expect(st(201));
    const otp = ctx.fakes.mailer.lastOtpFor(email);
    const wrong = otp === '000000' ? '111111' : '000000';
    const res = await ctx
      .http()
      .post('/auth/verify-email')
      .send({ email, otp: wrong })
      .expect(st(422));
    expect(res.body.code).toBe('OTP_INVALID');
    expect(res.body.details.remainingAttempts).toEqual(expect.any(Number));
  });

  it('IT-FE01-09 - đăng ký trùng email đã kích hoạt → 409 EMAIL_ALREADY_EXISTS', async () => {
    const res = await register(seedCredentials().CUSTOMER.email).expect(st(409));
    expect(res.body.code).toBe('EMAIL_ALREADY_EXISTS');
  });

  it('IT-FE01-10 - đăng nhập khi chưa xác thực email → 403 EMAIL_NOT_VERIFIED', async () => {
    const email = 'not-verified@e2e.test';
    await register(email).expect(st(201));
    const res = await ctx
      .http()
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(st(403));
    expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('IT-FE01-11 - làm mới phiên bằng refresh token → 200, cấp access token mới dùng được', async () => {
    const { email, password } = seedCredentials().DESIGNER;
    const login = await ctx.http().post('/auth/login').send({ email, password }).expect(st(200));
    const res = await ctx
      .http()
      .post('/auth/refresh')
      .send({ refreshToken: login.body.refreshToken })
      .expect(st(200));
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.refreshToken).not.toBe(login.body.refreshToken);
    await ctx.http().get('/users/me').set(bearer(res.body.accessToken)).expect(st(200));
  });

  it('IT-FE01-12 - đăng xuất rồi dùng lại refresh token → 401', async () => {
    const { email, password } = seedCredentials().SUPPLIER;
    const login = await ctx.http().post('/auth/login').send({ email, password }).expect(st(200));
    await ctx
      .http()
      .post('/auth/logout')
      .send({ refreshToken: login.body.refreshToken })
      .expect(st(200));
    const res = await ctx
      .http()
      .post('/auth/refresh')
      .send({ refreshToken: login.body.refreshToken })
      .expect(st(401));
    expect(['TOKEN_REVOKED', 'INVALID_REFRESH_TOKEN', 'REFRESH_TOKEN_REUSED']).toContain(res.body.code);
  });

  it('IT-FE01-13 - quên mật khẩu → OTP qua email → đặt lại → đăng nhập bằng mật khẩu mới', async () => {
    const email = 'reset@e2e.test';
    await register(email).expect(st(201));
    await ctx
      .http()
      .post('/auth/verify-email')
      .send({ email, otp: ctx.fakes.mailer.lastOtpFor(email) })
      .expect(st(200));
    await ctx.http().post('/auth/forgot-password').send({ email }).expect(st(200));
    const otp = ctx.fakes.mailer.lastOtpFor(email);
    const newPassword = 'Renewed@54321';
    await ctx
      .http()
      .post('/auth/reset-password')
      .send({ email, otp, newPassword })
      .expect(st(200));
    await ctx.http().post('/auth/login').send({ email, password: PASSWORD }).expect(st(401));
    await ctx.http().post('/auth/login').send({ email, password: newPassword }).expect(st(200));
  });

  it('IT-FE01-14 - đổi mật khẩu với mật khẩu hiện tại sai → 401 INVALID_CURRENT_PASSWORD', async () => {
    const res = await ctx
      .http()
      .put('/users/me/password')
      .set(await as(ctx, 'STAFF'))
      .send({ currentPassword: 'Wrong@99999', newPassword: 'Another@12345' })
      .expect(st(401));
    expect(res.body.code).toBe('INVALID_CURRENT_PASSWORD');
  });

  it('IT-FE01-15 - Admin tạo tài khoản DESIGNER thiếu designerProfile → 422 DESIGNER_PROFILE_REQUIRED', async () => {
    const res = await ctx
      .http()
      .post('/admin/users')
      .set(await as(ctx, 'ADMIN'))
      .send({ email: 'new-designer@e2e.test', fullName: 'Designer Mới', role: 'DESIGNER' })
      .expect(st(422));
    expect(res.body.code).toBe('DESIGNER_PROFILE_REQUIRED');
  });

  it('IT-FE01-16 - Admin tạo tài khoản STAFF → INVITED, email mời; nhận lời mời bằng OTP → đăng nhập được', async () => {
    const email = 'new-staff@e2e.test';
    const created = await ctx
      .http()
      .post('/admin/users')
      .set(await as(ctx, 'ADMIN'))
      .send({ email, fullName: 'Nhân Viên Mới', role: 'STAFF' })
      .expect(st(201));
    expect(created.body.user.status).toBe('INVITED');
    const otp = ctx.fakes.mailer.lastOtpFor(email);
    expect(otp).toMatch(/^\d{6}$/);
    await ctx
      .http()
      .post('/auth/accept-invite')
      .send({ email, otp, password: PASSWORD })
      .expect(st(200));
    const login = await ctx.http().post('/auth/login').send({ email, password: PASSWORD }).expect(st(200));
    expect(login.body.user.role).toBe('STAFF');
  });

  it('IT-FE01-17 - Admin khóa tài khoản → người đó đăng nhập bị 403 ACCOUNT_LOCKED', async () => {
    const email = 'to-lock@e2e.test';
    await register(email).expect(st(201));
    await ctx
      .http()
      .post('/auth/verify-email')
      .send({ email, otp: ctx.fakes.mailer.lastOtpFor(email) })
      .expect(st(200));
    await ctx
      .http()
      .patch(`/admin/users/${await userId(ctx, email)}/status`)
      .set(await as(ctx, 'ADMIN'))
      .send({ action: 'LOCK' })
      .expect(st(200));
    const res = await ctx
      .http()
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(st(403));
    expect(res.body.code).toBe('ACCOUNT_LOCKED');
  });

  it('IT-FE01-18 - role không phải ADMIN gọi API quản trị tài khoản → 403', async () => {
    for (const role of ['STAFF', 'DESIGNER', 'CUSTOMER', 'SUPPLIER'] as const) {
      const res = await ctx.http().get('/admin/users').set(await as(ctx, role)).expect(st(403));
      expect(res.body.code).toEqual(expect.any(String));
    }
  });
});
