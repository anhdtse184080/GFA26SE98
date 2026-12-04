import { describe, expect, it } from 'vitest';
import { NotFoundError } from '../../../src/common/errors/index.js';
import { UserDetailResponseDto } from '../../../src/modules/users/dto/users.response.dto.js';
import { caught, makeUser } from '../../helpers/index.js';
import { createUsersHarness } from './users-harness.js';

describe('UT_UserProfile', () => {
  it('UT_UserProfile UTCID01 - user đã đăng nhập → trả hồ sơ không có password_hash / code_hash', async () => {
    const user = makeUser('DESIGNER', {
      passwordHash: 'hashed:Secret123',
      refreshTokenHash: 'f'.repeat(64),
      sessionId: 'sid',
    });
    const h = createUsersHarness([user]);
    const loaded = await h.service.getWithProfiles(user.id);
    const body = UserDetailResponseDto.from(loaded);

    expect(body).toMatchObject({
      id: user.id,
      email: user.email,
      role: 'DESIGNER',
      profile: { type: 'DESIGNER', employeeCode: user.designerProfile!.employeeCode },
    });
    const json = JSON.stringify(body);
    expect(json).not.toMatch(/passwordHash|password_hash|codeHash|code_hash/);
    expect(json).not.toMatch(/refreshTokenHash|sessionId/);
    expect(json).not.toContain('Secret123');
  });

  it('UT_UserProfile UTCID02 - sửa họ tên và số điện thoại hợp lệ → lưu giá trị mới', async () => {
    const user = makeUser('CUSTOMER', { fullName: 'Tên Cũ', phone: '0900000000' });
    const h = createUsersHarness([user]);
    const updated = await h.service.updateProfile(user.id, {
      fullName: 'Tên Mới',
      phone: '0911222333',
    });
    expect(updated).toMatchObject({ fullName: 'Tên Mới', phone: '0911222333' });
    expect(h.repo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: user.id,
        fullName: 'Tên Mới',
        phone: '0911222333',
      }),
    );
    expect(h.uow.runs).toBe(1);
  });

  it('UT_UserProfile UTCID03 - id user không tồn tại → NotFoundError USER_NOT_FOUND', async () => {
    const h = createUsersHarness();
    const error = await caught(h.service.getWithProfiles('missing-id'));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('USER_NOT_FOUND');
    const patchError = await caught(
      h.service.updateProfile('missing-id', { fullName: 'X' }),
    );
    expect(patchError).toBeInstanceOf(NotFoundError);
    expect(h.repo.save).not.toHaveBeenCalled();
  });
});
