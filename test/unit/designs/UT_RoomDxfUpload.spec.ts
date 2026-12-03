import { describe, expect, it } from 'vitest';
import {
  ForbiddenError,
  RequestValidationError,
} from '../../../src/common/errors/index.js';
import { authOf, caught, makeUser, uploaded, uuid } from '../../helpers/index.js';
import { block, createDesignsHarness, drawing } from './designs-harness.js';

/**
 * Bản RENDER_3D hiện tại (giai đoạn chọn sản phẩm). File gốc tầng 1: sofa S1 trong phòng khách (giao cho Member) và tủ T1
 * thuộc phòng khác (không giao). Member upload DXF đã sửa.
 */
async function setup(options: { floors?: number; assigned?: boolean } = {}) {
  const h = await createDesignsHarness({ projectStatus: 'PRODUCT_SELECTION', floors: options.floors ?? 1 });
  h.milestone('LAYOUT_2D').status = 'PAID';
  const floor = h.floors[0];
  const room1 = h.roomIdByFloor.get(floor.id)!;
  const otherRoom = uuid();
  const v1 = h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT' });
  h.addElement(v1, { dxfHandle: 'S1', roomId: room1, categoryId: uuid() });
  h.addElement(v1, { dxfHandle: 'T1', roomId: otherRoom, categoryId: uuid(), blockName: 'SOFA-01' });
  h.cad.register(
    'BASE',
    drawing([
      block({ handle: 'S1', x: 1, y: 1, insert: { x: 1000, y: 1000 } }),
      block({ handle: 'T1', x: 4, y: 4, insert: { x: 4000, y: 4000 } }),
    ]),
  );
  for (const f of h.floors) h.addDrawingAsset(v1, f, 'BASE');
  const member = makeUser('DESIGNER');
  h.members.isMember.mockImplementation((_p, uid) => Promise.resolve(uid === member.id));
  h.members.findAssignedRoomIds.mockImplementation((_p, uid) =>
    Promise.resolve(uid === member.id && options.assigned !== false ? [room1] : []),
  );
  return { h, v1, room1, otherRoom, member, asMember: authOf(member) };
}

describe('UT_RoomDxfUpload', () => {
  it('UT_RoomDxfUpload UTCID01 - Member có phòng được giao, DXF đổi trong phòng → thay đổi vào nháp; không tạo version', async () => {
    const { h, v1, room1, asMember } = await setup();
    const file = h.cad.register(
      'UP-1',
      drawing([
        block({ handle: 'S1', x: 3, y: 2, insert: { x: 3000, y: 2000 } }),
        block({ handle: 'T1', x: 4, y: 4, insert: { x: 4000, y: 4000 } }),
      ]),
    );

    const result = await h.roomUploads.uploadToDrafts(v1.id, asMember, uploaded(file, 'phong-khach.dxf'));

    expect(result.accepted).toEqual([
      expect.objectContaining({ op: 'MOVE', handle: 'S1', roomId: room1 }),
    ]);
    expect(result.ignored).toEqual([]);
    expect(result.drafts).toEqual([expect.objectContaining({ roomId: room1, changeCount: 1, status: 'DRAFT' })]);
    const draft = [...h.draftStore.values()][0];
    expect(draft.layoutChanges).toHaveLength(1);
    expect(draft.layoutChanges[0]).toMatchObject({ op: 'MOVE', handle: 'S1', at: { x: 3, y: 2 } });
    expect(h.stageOf('RENDER_3D')).toHaveLength(1);
  });

  it('UT_RoomDxfUpload UTCID02 - DXF đổi ngoài phòng được giao → thay đổi nằm trong ignored', async () => {
    const { h, v1, asMember } = await setup();
    const file = h.cad.register(
      'UP-2',
      drawing([
        block({ handle: 'S1', x: 1, y: 1, insert: { x: 1000, y: 1000 } }),
        block({ handle: 'T1', x: 4.5, y: 4.5, insert: { x: 4500, y: 4500 } }),
      ]),
    );

    const result = await h.roomUploads.uploadToDrafts(v1.id, asMember, uploaded(file, 'x.dxf'));

    expect(result.accepted).toEqual([]);
    expect(result.ignored).toEqual([
      expect.objectContaining({ handle: 'T1', reason: 'OUTSIDE_ASSIGNED_ROOMS' }),
    ]);
    expect(result.drafts).toEqual([]);
    expect(h.draftStore.size).toBe(0);
  });

  it('UT_RoomDxfUpload UTCID03 - Member chưa được giao phòng nào → ForbiddenError ROOM_NOT_ASSIGNED', async () => {
    const { h, v1, asMember } = await setup({ assigned: false });
    const file = h.cad.register('UP-3', drawing([block({ handle: 'S1', x: 3, y: 3 })]));
    const error = await caught(h.roomUploads.uploadToDrafts(v1.id, asMember, uploaded(file, 'x.dxf')));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('ROOM_NOT_ASSIGNED');
    expect(h.draftStore.size).toBe(0);
  });

  it('UT_RoomDxfUpload UTCID04 - version nhiều tầng mà không gửi floorId → bị chặn 400 (RequestValidationError field floorId)', async () => {
    const { h, v1, asMember } = await setup({ floors: 2 });
    const file = h.cad.register('UP-4', drawing([block({ handle: 'S1', x: 3, y: 3 })]));
    const error = await caught(h.roomUploads.uploadToDrafts(v1.id, asMember, uploaded(file, 'x.dxf')));
    expect(error).toBeInstanceOf(RequestValidationError);
    expect(JSON.stringify(error.details)).toContain('floorId');
    expect(h.draftStore.size).toBe(0);
  });
});
