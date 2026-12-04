import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCredentials } from '../../helpers/e2e/database.js';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';

/** File e2e mẫu: đăng nhập + đọc hồ sơ (FE-01). */
describe('Auth API (FE-01)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('IT-FE01-01 - đăng nhập đúng → 200, có token, không lộ passwordHash', async () => {
    const { email, password } = seedCredentials().CUSTOMER;
    const res = await ctx
      .http()
      .post('/auth/login')
      .send({ email, password })
      .expect(200);

    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.refreshToken).toEqual(expect.any(String));
    expect(res.body.user).toMatchObject({ email, role: 'CUSTOMER' });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|password_hash/);

    const [row] = await ctx.db.query(
      'SELECT last_login_at, session_id FROM users WHERE email = $1',
      [email],
    );
    expect(row.last_login_at).not.toBeNull();
    expect(row.session_id).not.toBeNull();
  });

  it('IT-FE01-02 - sai mật khẩu → 401', async () => {
    const { email } = seedCredentials().STAFF;
    await ctx
      .http()
      .post('/auth/login')
      .send({ email, password: 'Wrong@12345' })
      .expect(401);
  });

  it('IT-FE01-03 - body thiếu trường / có trường lạ → 400', async () => {
    await ctx
      .http()
      .post('/auth/register')
      .send({ email: 'new@e2e.test' })
      .expect(400);
    await ctx
      .http()
      .post('/auth/register')
      .send({
        email: 'new@e2e.test',
        password: 'Strong@12345',
        fullName: 'Người mới',
        role: 'ADMIN',
      })
      .expect(400);
  });

  it('IT-FE01-04 - GET /users/me không có token → 401', async () => {
    await ctx.http().get('/users/me').expect(401);
  });

  it('IT-FE01-05 - GET /users/me với token của từng role → 200', async () => {
    for (const role of ['ADMIN', 'STAFF', 'DESIGNER', 'SUPPLIER', 'CUSTOMER'] as const) {
      const token = await ctx.login(role);
      const res = await ctx
        .http()
        .get('/users/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(res.body.role).toBe(role);
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|refreshToken/);
    }
  });

  it('IT-FE01-06 - đăng ký customer → OTP gửi qua mailer giả', async () => {
    await ctx
      .http()
      .post('/auth/register')
      .send({
        email: 'otp@e2e.test',
        password: 'Strong@12345',
        fullName: 'Khách OTP',
      })
      .expect(201);
    expect(ctx.fakes.mailer.lastOtpFor('otp@e2e.test')).toMatch(/^\d{6}$/);
  });
});
