import { OtpService } from '../../../src/modules/otp/otp.service.js';
import type { User } from '../../../src/modules/users/entities/user.entity.js';
import { UsersService } from '../../../src/modules/users/users.service.js';
import {
  FakeClock,
  FakeMailer,
  fakeConfig,
  fakeUnitOfWork,
  InMemoryOtpRepository,
  inMemoryUsersRepository,
} from '../../helpers/index.js';

/** UsersService thật + OtpService thật, UsersRepository có trạng thái trong bộ nhớ. */
export function createUsersHarness(initial: User[] = []) {
  const clock = new FakeClock();
  const mailer = new FakeMailer();
  const uow = fakeUnitOfWork();
  const config = fakeConfig();
  const { repo, store } = inMemoryUsersRepository(initial);
  const otpRepo = new InMemoryOtpRepository();
  const otp = new OtpService(otpRepo.asRepository(), clock, uow, config);
  const service = new UsersService(repo, otp, uow, clock, mailer, config);
  return { service, repo, store, otpRepo, otp, clock, mailer, uow };
}
