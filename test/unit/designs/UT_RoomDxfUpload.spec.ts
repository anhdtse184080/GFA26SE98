import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ForbiddenError,
  RequestValidationError,
} from '../../../src/common/errors/index.js';
import { authOf, caught, makeUser, uploaded, uuid } from '../../helpers/index.js';
import { block, createDesignsHarness, drawing } from './designs-harness.js';

/**
 * Bản LAYOUT_2D hiện tại (giai đoạn mặt bằng; bước chọn sản phẩm không upload DXF). File gốc tầng 1: sofa S1 trong phòng khách (giao cho Member) và tủ T1
 * thuộc phòng khác (không giao). Member upload DXF đã sửa.
 */
async function setup(options: { floors?: number; assigned?: boolean; projectStatus?: 'IN_DESIGN' | 'PRODUCT_SELECTION' } = {}) {
  const h = await createDesignsHarness({ projectStatus: options.projectStatus ?? 'IN_DESIGN', floors: options.floors ?? 1 });
  const floor = h.floors[0];
  const room1 = h.roomIdByFloor.get(floor.id)!;
  const otherRoom = uuid();
  const v1 = h.addVersion({ versionType: 'LAYOUT_2D', sourceType: 'UPLOAD' });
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
    expect(h.stageOf('LAYOUT_2D')).toHaveLength(1);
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

  it('UT_RoomDxfUpload UTCID05 - dự án PRODUCT_SELECTION (bước 3D chỉ đổi món) → BusinessRuleError LAYOUT_LOCKED_IN_PRODUCTS', async () => {
    const { h, asMember } = await setup({ projectStatus: 'PRODUCT_SELECTION' });
    const render = h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT' });
    h.addDrawingAsset(render, h.floors[0], 'BASE');
    const file = h.cad.register('UP-5', drawing([block({ handle: 'S1', x: 3, y: 2 })]));
    const error = await caught(h.roomUploads.uploadToDrafts(render.id, asMember, uploaded(file, 'x.dxf')));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('LAYOUT_LOCKED_IN_PRODUCTS');
    expect(h.draftStore.size).toBe(0);
  });

  it('UT_RoomDxfUpload UTCID06 - file lưu lại, tường / cửa lệch < 1 mm → không báo STRUCTURE_LEAD_ONLY', async () => {
    const { h, v1, asMember } = await setup();
    const withStructure = (dx: number) => {
      const d = drawing([
        block({ handle: 'S1', x: 3, y: 2, insert: { x: 3000, y: 2000 } }),
        block({ handle: 'T1', x: 4, y: 4, insert: { x: 4000, y: 4000 } }),
      ]);
      d.scene.wallSegments = [[[0, 1.0004999 + dx], [5, 1.0004999 + dx]]];
      d.scene.openings = [
        { handle: 'D1', blockName: 'DOOR-01', type: 'DOOR', x: 2.0004999 + dx, y: 0, rotation: 0, width: 0.9, wallKind: null, wallIndex: null },
      ];
      return d;
    };
    const base = withStructure(0);
    base.blocks = drawing([
      block({ handle: 'S1', x: 1, y: 1, insert: { x: 1000, y: 1000 } }),
      block({ handle: 'T1', x: 4, y: 4, insert: { x: 4000, y: 4000 } }),
    ]).blocks;
    h.cad.register('BASE', base);
    const file = h.cad.register('UP-6', withStructure(0.0000002));

    const result = await h.roomUploads.uploadToDrafts(v1.id, asMember, uploaded(file, 'x.dxf'));

    expect(result.ignored.filter((i) => i.reason === 'STRUCTURE_LEAD_ONLY')).toEqual([]);
    expect(result.accepted).toEqual([expect.objectContaining({ op: 'MOVE', handle: 'S1' })]);
  });
});
