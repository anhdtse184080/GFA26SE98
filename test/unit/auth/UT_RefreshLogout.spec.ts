import { afterEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedError } from '../../../src/common/errors/index.js';
import { caught, makeUser } from '../../helpers/index.js';
import { createAuthHarness } from './auth-harness.js';

async function loggedIn() {
  const user = makeUser('CUSTOMER', { passwordHash: 'hashed:Password123' });
  const h = createAuthHarness([user]);
  const tokens = await h.auth.login(user);
  return { h, user, tokens };
}

describe('UT_RefreshLogout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('UT_RefreshLogout UTCID01 - refresh token hợp lệ và là token hiện tại → cặp token mới, hash refresh được xoay', async () => {
    const { h, user, tokens } = await loggedIn();
    const hashBefore = user.refreshTokenHash;
    const next = await h.auth.refresh(tokens.refreshToken);

    expect(next.accessToken).toEqual(expect.any(String));
    expect(next.refreshToken).not.toBe(tokens.refreshToken);
    expect(user.refreshTokenHash).not.toBe(hashBefore);
    expect(h.usersRepo.rotateRefreshTokenHash).toHaveBeenCalledWith(
      user.id,
      user.sessionId,
      hashBefore,
      user.refreshTokenHash,
    );
  });

  it('UT_RefreshLogout UTCID02 - dùng lại refresh token cũ → UnauthorizedError (REFRESH_TOKEN_REUSED), phiên bị thu hồi', async () => {
    const { h, user, tokens } = await loggedIn();
    await h.auth.refresh(tokens.refreshToken);
    const error = await caught(h.auth.refresh(tokens.refreshToken));
    expect(error).toBeInstanceOf(UnauthorizedError);
    expect(error.code).toBe('REFRESH_TOKEN_REUSED');
    expect(user.sessionId).toBeNull();
    expect(user.refreshTokenHash).toBeNull();
  });

  it('UT_RefreshLogout UTCID03 - refresh token hết hạn → UnauthorizedError (INVALID_REFRESH_TOKEN)', async () => {
    const { h, tokens } = await loggedIn();
    // REFRESH_TOKEN_EXPIRES_IN = 7d; jsonwebtoken đọc giờ hệ thống.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 7 * 86_400_000 + 1_000);
    const error = await caught(h.auth.refresh(tokens.refreshToken));
    expect(error).toBeInstanceOf(UnauthorizedError);
    expect(error.code).toBe('INVALID_REFRESH_TOKEN');
  });

  it('UT_RefreshLogout UTCID04 - logout với refresh token hợp lệ → xóa phiên, refresh token bị thu hồi', async () => {
    const { h, user, tokens } = await loggedIn();
    await h.auth.logout(tokens.refreshToken);
    expect(user.sessionId).toBeNull();
    expect(user.refreshTokenHash).toBeNull();
    expect(h.usersRepo.save).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: null, refreshTokenHash: null }),
    );
    const error = await caught(h.auth.refresh(tokens.refreshToken));
    expect(error).toBeInstanceOf(UnauthorizedError);
    expect(error.code).toBe('TOKEN_REVOKED');
  });
});
