import { EventEmitter2 } from '@nestjs/event-emitter';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ConflictError,
  NotFoundError,
} from '../../../src/common/errors/index.js';
import { DesignStylesController } from '../../../src/modules/design-styles/design-styles.controller.js';
import { DesignStylesRepository } from '../../../src/modules/design-styles/design-styles.repository.js';
import { DesignStylesService } from '../../../src/modules/design-styles/design-styles.service.js';
import { DesignStyle } from '../../../src/modules/design-styles/entities/design-style.entity.js';
import { build, caught, mockOf, uuid } from '../../helpers/index.js';

const makeStyle = (overrides: Partial<DesignStyle> = {}) =>
  build(DesignStyle, {
    id: uuid(),
    code: 'JAPANDI',
    name: 'Japandi',
    description: null,
    imageUrl: null,
    isActive: true,
    ...overrides,
  });

describe('UT_DesignStyles', () => {
  let repo: ReturnType<typeof mockOf<DesignStylesRepository>>;
  let events: EventEmitter2;
  let service: DesignStylesService;

  beforeEach(() => {
    repo = mockOf(DesignStylesRepository);
    repo.save.mockImplementation((s) => Promise.resolve(s));
    events = new EventEmitter2();
    service = new DesignStylesService(repo, events);
  });

  it('UT_DesignStyles UTCID01 - Admin tạo phong cách mã chưa có → lưu ACTIVE', async () => {
    const changed: unknown[] = [];
    events.on('design-style.changed', (e) => changed.push(e));
    repo.createIfCodeAvailable.mockImplementation((input) =>
      Promise.resolve(makeStyle(input)),
    );
    const controller = new DesignStylesController(service);

    const body = await controller.create({
      code: 'WABI',
      name: 'Wabi Sabi',
    } as never);

    expect(body).toMatchObject({ code: 'WABI', name: 'Wabi Sabi', isActive: true });
    expect(repo.createIfCodeAvailable).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'WABI', isActive: true }),
    );
  });

  it('UT_DesignStyles UTCID02 - trùng (code thật kiểm UQ theo code) → ConflictError DESIGN_STYLE_CODE_EXISTS', async () => {
    repo.createIfCodeAvailable.mockResolvedValue(null);
    const error = await caught(
      service.create({
        code: 'JAPANDI',
        name: 'Japandi',
        description: null,
        imageUrl: null,
        isActive: true,
      }),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('DESIGN_STYLE_CODE_EXISTS');
  });

  it('UT_DesignStyles UTCID03 - Admin ẩn phong cách → INACTIVE, không có trong danh sách đang hoạt động', async () => {
    const style = makeStyle();
    repo.findById.mockResolvedValue(style);
    const saved = await service.update(style.id, { isActive: false });
    expect(saved.isActive).toBe(false);
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: style.id, isActive: false }),
    );

    // Danh sách cho người dùng thường: lọc isActive = true ở repository.
    const visible = makeStyle({ code: 'SCANDI' });
    repo.findAll.mockImplementation((isActive) =>
      Promise.resolve(
        [saved, visible].filter(
          (s) => isActive === undefined || s.isActive === isActive,
        ),
      ),
    );
    const list = await service.list(true);
    expect(list.map((s) => s.code)).toEqual(['SCANDI']);
    expect(repo.findAll).toHaveBeenCalledWith(true);
  });

  it('UT_DesignStyles UTCID04 - id phong cách không tồn tại → NotFoundError DESIGN_STYLE_NOT_FOUND', async () => {
    repo.findById.mockResolvedValue(null);
    const error = await caught(service.update(uuid(), { name: 'X' }));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('DESIGN_STYLE_NOT_FOUND');
    expect(repo.save).not.toHaveBeenCalled();
  });
});
