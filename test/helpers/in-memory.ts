import { randomUUID } from 'node:crypto';
import {
  type OtpPurpose,
  OtpVerification,
} from '../../src/modules/otp/entities/otp-verification.entity.js';
import type {
  NewOtp,
  OtpRepository,
} from '../../src/modules/otp/otp.repository.js';
import { User } from '../../src/modules/users/entities/user.entity.js';
import { UsersRepository } from '../../src/modules/users/users.repository.js';
import { mockOf } from './mocks.js';

/**
 * `OtpRepository` trong bộ nhớ (giữ đúng ngữ nghĩa các method của repository thật).
 * Dùng với `OtpService` thật để test OTP (hết hạn, đếm lần sai, cooldown) không cần DB.
 */
export class InMemoryOtpRepository {
  readonly rows: OtpVerification[] = [];

  create(otp: NewOtp): Promise<OtpVerification> {
    const row = Object.assign(new OtpVerification(), {
      ...otp,
      id: randomUUID(),
      attemptCount: 0,
      verifiedAt: null,
    });
    this.rows.push(row);
    return Promise.resolve(row);
  }

  findLatest(userId: string, purpose: OtpPurpose) {
    return Promise.resolve(this.newest(userId, purpose, false));
  }

  findLatestUnverified(userId: string, purpose: OtpPurpose) {
    return Promise.resolve(this.newest(userId, purpose, true));
  }

  invalidatePending(userId: string, purpose: OtpPurpose, at: Date) {
    let affected = 0;
    for (const row of this.rows) {
      if (
        row.userId === userId &&
        row.purpose === purpose &&
        row.verifiedAt === null &&
        row.expiresAt.getTime() > at.getTime()
      ) {
        row.expiresAt = at;
        affected += 1;
      }
    }
    return Promise.resolve(affected);
  }

  incrementAttempts(id: string) {
    const row = this.rows.find((r) => r.id === id);
    if (!row) return Promise.resolve(null);
    row.attemptCount += 1;
    return Promise.resolve(row.attemptCount);
  }

  markVerified(id: string, at: Date) {
    const row = this.rows.find((r) => r.id === id && r.verifiedAt === null);
    if (!row) return Promise.resolve(false);
    row.verifiedAt = at;
    return Promise.resolve(true);
  }

  private newest(userId: string, purpose: OtpPurpose, unverifiedOnly: boolean) {
    const candidates = this.rows.filter(
      (r) =>
        r.userId === userId &&
        r.purpose === purpose &&
        (!unverifiedOnly || r.verifiedAt === null),
    );
    candidates.sort(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() ||
        b.expiresAt.getTime() - a.expiresAt.getTime(),
    );
    return candidates[0] ?? null;
  }

  asRepository(): OtpRepository {
    return this as unknown as OtpRepository;
  }
}

/**
 * `UsersRepository` mock có trạng thái: các method đọc / ghi user cơ bản chạy trên Map trong bộ nhớ
 * (vẫn là `vi.fn` để kiểm tra tham số), các method khác là `vi.fn()` rỗng.
 */
export function inMemoryUsersRepository(initial: User[] = []) {
  const store = new Map<string, User>(initial.map((u) => [u.id, u]));
  const repo = mockOf(UsersRepository);
  repo.findById.mockImplementation((id: string) =>
    Promise.resolve(store.get(id) ?? null),
  );
  repo.findByIdWithProfiles.mockImplementation((id: string) =>
    Promise.resolve(store.get(id) ?? null),
  );
  repo.findByEmail.mockImplementation((email: string) =>
    Promise.resolve([...store.values()].find((u) => u.email === email) ?? null),
  );
  repo.save.mockImplementation((user: User) => {
    store.set(user.id, user);
    return Promise.resolve(user);
  });
  repo.createIfEmailAvailable.mockImplementation((input) => {
    if ([...store.values()].some((u) => u.email === input.email)) {
      return Promise.resolve(null);
    }
    const user = Object.assign(new User(), {
      ...input,
      id: randomUUID(),
      activatedAt: null,
      lastLoginAt: null,
      sessionId: null,
      refreshTokenHash: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    store.set(user.id, user);
    return Promise.resolve(user);
  });
  repo.rotateRefreshTokenHash.mockImplementation(
    (userId: string, sessionId: string, expected: string, next: string) => {
      const user = store.get(userId);
      if (
        !user ||
        user.sessionId !== sessionId ||
        user.refreshTokenHash !== expected
      ) {
        return Promise.resolve(false);
      }
      user.refreshTokenHash = next;
      return Promise.resolve(true);
    },
  );
  return { repo, store };
}
