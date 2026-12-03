import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import { bearer, st } from '../../helpers/e2e/flows.js';

/** ST-NFR05: bảo vệ dữ liệu – mật khẩu băm bcrypt thật, OTP chỉ lưu dạng băm, API không trả trường nhạy cảm. */
describe('Non-functional: data protection (ST-NFR05)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp({ realPasswordHasher: true });
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('ST-NFR05 - mật khẩu lưu dạng bcrypt, OTP lưu dạng băm, response không lộ passwordHash / codeHash', async () => {
    const email = 'nfr05@e2e.test';
    const password = 'Secr3t@Pass2026';
    await ctx.http().post('/auth/register').send({ email, password, fullName: 'Kiểm Thử Bảo Mật' }).expect(st(201));
    const otp = ctx.fakes.mailer.lastOtpFor(email) as string;

    const [user] = await ctx.db.query('SELECT id, password_hash FROM users WHERE email = $1', [email]);
    expect(user.password_hash).toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(user.password_hash).not.toContain(password);
    const otps = await ctx.db.query('SELECT code_hash FROM otp_verifications WHERE user_id = $1', [user.id]);
    expect(otps.length).toBeGreaterThan(0);
    for (const row of otps) {
      expect(row.code_hash).not.toBe(otp);
      expect(row.code_hash).not.toContain(otp);
    }

    await ctx.http().post('/auth/verify-email').send({ email, otp }).expect(st(200));
    await ctx.http().post('/auth/login').send({ email, password: 'Wrong@Pass2026' }).expect(st(401));
    const login = await ctx.http().post('/auth/login').send({ email, password }).expect(st(200));
    const me = await ctx.http().get('/users/me').set(bearer(login.body.accessToken)).expect(st(200));
    const dump = JSON.stringify([login.body, me.body]);
    expect(dump).not.toMatch(/passwordHash|password_hash|codeHash|code_hash/);
    expect(dump).not.toContain(password);
  });
});
