import { describe, expect, it } from 'vitest';
import {
  ForbiddenError,
  UnauthorizedError,
} from '../../../src/common/errors/index.js';
import type { UserStatus } from '../../../src/modules/users/entities/user.entity.js';
import { caught, makeUser } from '../../helpers/index.js';
import { createAuthHarness } from './auth-harness.js';

const EMAIL = 'login@example.test';
const PASSWORD = 'Password123';

function withUser(status: UserStatus = 'ACTIVE') {
  const user = makeUser('STAFF', {
    email: EMAIL,
    passwordHash: `hashed:${PASSWORD}`,
    status,
    sessionId: 'old-session',
    refreshTokenHash: 'old-hash',
  });
  return { h: createAuthHarness([user]), user };
}

describe('UT_Login', () => {
  it('UT_Login UTCID01 - ACTIVE, mật khẩu đúng → access + refresh token; lưu session id mới, thay phiên cũ', async () => {
    const { h, user } = withUser();
    const validated = await h.auth.validateCredentials(EMAIL, PASSWORD);
    const tokens = await h.auth.login(validated);

    expect(tokens.accessToken).toEqual(expect.any(String));
    expect(tokens.refreshToken).toEqual(expect.any(String));
    const payload = h.jwt.decode<{ sub: string; role: string; sid: string }>(
      tokens.accessToken,
    );
    expect(payload).toMatchObject({ sub: user.id, role: 'STAFF' });
    expect(user.sessionId).not.toBe('old-session');
    expect(payload.sid).toBe(user.sessionId);
    expect(user.refreshTokenHash).not.toBe('old-hash');
    expect(user.refreshTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(user.lastLoginAt).toEqual(h.clock.now());
    expect(h.usersRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: user.id, sessionId: payload.sid }),
    );
  });

  it('UT_Login UTCID02 - ACTIVE, sai mật khẩu → UnauthorizedError INVALID_CREDENTIALS', async () => {
    const { h } = withUser();
    const error = await caught(h.auth.validateCredentials(EMAIL, 'Wrong123'));
    expect(error).toBeInstanceOf(UnauthorizedError);
    expect(error.code).toBe('INVALID_CREDENTIALS');
  });

  it('UT_Login UTCID03 - email không tồn tại → UnauthorizedError INVALID_CREDENTIALS', async () => {
    const { h } = withUser();
    const error = await caught(
      h.auth.validateCredentials('nobody@example.test', PASSWORD),
    );
    expect(error).toBeInstanceOf(UnauthorizedError);
    expect(error.code).toBe('INVALID_CREDENTIALS');
  });

  it('UT_Login UTCID04 - user INVITED → ForbiddenError (code thật EMAIL_NOT_VERIFIED)', async () => {
    const { h } = withUser('INVITED');
    const error = await caught(h.auth.validateCredentials(EMAIL, PASSWORD));
    expect(error).toBeInstanceOf(ForbiddenError);
    // Excel ghi ACCOUNT_NOT_ACTIVE; code thật EMAIL_NOT_VERIFIED.
    expect(error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('UT_Login UTCID05 - user LOCKED → ForbiddenError ACCOUNT_LOCKED', async () => {
    const { h } = withUser('LOCKED');
    const error = await caught(h.auth.validateCredentials(EMAIL, PASSWORD));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('ACCOUNT_LOCKED');
  });

  it('UT_Login UTCID06 - user INACTIVE → ForbiddenError (code thật ACCOUNT_INACTIVE)', async () => {
    const { h } = withUser('INACTIVE');
    const error = await caught(h.auth.validateCredentials(EMAIL, PASSWORD));
    expect(error).toBeInstanceOf(ForbiddenError);
    // Excel ghi ACCOUNT_NOT_ACTIVE; code thật ACCOUNT_INACTIVE.
    expect(error.code).toBe('ACCOUNT_INACTIVE');
  });
});
