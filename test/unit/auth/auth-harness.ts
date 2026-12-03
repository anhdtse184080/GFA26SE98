import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../../../src/modules/auth/auth.service.js';
import { OtpService } from '../../../src/modules/otp/otp.service.js';
import type { User } from '../../../src/modules/users/entities/user.entity.js';
import { UsersService } from '../../../src/modules/users/users.service.js';
import {
  DEFAULT_TEST_ENV,
  FakeClock,
  FakeMailer,
  FakePasswordHasher,
  fakeConfig,
  fakeUnitOfWork,
  InMemoryOtpRepository,
  inMemoryUsersRepository,
} from '../../helpers/index.js';

/**
 * AuthService thật + UsersService thật + OtpService thật; chỉ repository (users, otp) và port (mailer,
 * hasher, clock) là giả. JwtService thật (thư viện, ký HS256 trong bộ nhớ).
 */
export function createAuthHarness(initialUsers: User[] = []) {
  const clock = new FakeClock('2026-12-01T03:00:00Z');
  const mailer = new FakeMailer();
  const hasher = new FakePasswordHasher();
  const uow = fakeUnitOfWork();
  const config = fakeConfig();
  const { repo: usersRepo, store } = inMemoryUsersRepository(initialUsers);
  const otpRepo = new InMemoryOtpRepository();
  const otp = new OtpService(otpRepo.asRepository(), clock, uow, config);
  const users = new UsersService(usersRepo, otp, uow, clock, mailer, config);
  const jwt = new JwtService({
    secret: DEFAULT_TEST_ENV.JWT_SECRET as string,
    signOptions: { algorithm: 'HS256', expiresIn: '15m' },
  });
  const auth = new AuthService(users, otp, jwt, hasher, mailer, config);
  return {
    auth,
    users,
    otp,
    usersRepo,
    store,
    otpRepo,
    clock,
    mailer,
    hasher,
    jwt,
    /** OTP 6 số trong email gần nhất gửi tới `email`. */
    otpFor: (email: string) => mailer.lastOtpFor(email),
  };
}

export type AuthHarness = ReturnType<typeof createAuthHarness>;
