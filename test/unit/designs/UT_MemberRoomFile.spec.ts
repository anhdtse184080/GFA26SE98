import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ForbiddenError } from '../../../src/common/errors/index.js';
import type { CadDrawing } from '../../../src/common/ports/cad-files.js';
import type { UploadLayoutInput } from '../../../src/modules/designs/design-uploads.service.js';
import { DxfCadFiles } from '../../../src/infrastructure/dxf-cad-files.js';
import { authOf, caught, makeUser, uploaded, uuid } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

/**
 * `GET /design-versions/:id/room-file`: Member tải file DXF chỉ còn đồ của phòng được giao (tường, cửa giữ đủ), sửa rồi
 * upload lại qua `uploadToDrafts`. Dùng file thật `test/fixtures/multi-designer/01-v1-tang-1.dxf` (4 phòng: Living room,
 * Stair hall, Kitchen / dining, WC) và `DxfCadFiles` thật; Member được giao Kitchen / dining.
 */
const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/multi-designer/${name}`, import.meta.url));

const layout = (overrides: Partial<UploadLayoutInput> = {}): UploadLayoutInput => ({
  title: 'v1',
  description: null,
  revisionType: null,
  addressedCommentIds: [],
  ...overrides,
});

const KITCHEN = 'Kitchen / dining';

async function setup() {
  const cad = new DxfCadFiles();
  const h = await createDesignsHarness({ cad });
  h.addVersion({ versionType: 'CONCEPT', status: 'APPROVED', sceneJson: null });
  const roomIds = new Map<string, string>();
  const roomId = (name: string) => {
    if (!roomIds.has(name)) roomIds.set(name, uuid());
    return roomIds.get(name)!;
  };
  h.apartments.findOrCreateRooms.mockImplementation((_a, floorId, inputs) =>
    Promise.resolve(
      inputs.map((i) => ({ id: i.reuseRoomId ?? roomId(i.name), floorId, name: i.name })) as never,
    ),
  );
  const original = fixture('01-v1-tang-1.dxf');
  const v1 = await h.uploads.uploadLayout(h.project.id, h.asLead, layout(), {
    files: [uploaded(original, '01-v1-tang-1.dxf')],
  });
  const member = makeUser('DESIGNER', { fullName: 'Member B' });
  const idle = makeUser('DESIGNER', { fullName: 'Member chưa giao phòng' });
  h.members.isMember.mockImplementation((_p, uid) => Promise.resolve(uid === member.id || uid === idle.id));
  h.members.findAssignedRoomIds.mockImplementation((_p, uid) =>
    Promise.resolve(uid === member.id ? [roomId(KITCHEN)] : []),
  );
  const read = (data: Buffer): CadDrawing => cad.readDxf(data, { wallHeight: 2.7 })!;
  return { h, cad, v1, original, read, roomId, asMember: authOf(member), asIdle: authOf(idle) };
}

describe('UT_MemberRoomFile', () => {
  it('UT_MemberRoomFile UTCID01 - Member nhận file chỉ còn đồ của phòng mình; tường, cửa, phòng của cả tầng giữ đủ; handle giữ nguyên', async () => {
    const { h, v1, original, read, roomId, asMember } = await setup();

    const file = await h.roomUploads.downloadRoomFile(v1.version.id, asMember);

    expect(file.fileName).toBe('layout-v1-phong-cua-toi.dxf');
    expect(file.contentType).toBe('application/dxf');
    const before = read(original);
    const mine = read(file.data);
    const kitchenHandles = [...h.elementStore.values()]
      .filter((e) => e.designVersionId === v1.version.id && e.roomId === roomId(KITCHEN))
      .map((e) => e.dxfHandle!)
      .sort((a, b) => a.localeCompare(b));
    expect(kitchenHandles.length).toBeGreaterThan(0);
    expect(kitchenHandles.length).toBeLessThan(before.blocks.length);
    expect(mine.blocks.map((b) => b.handle!).sort((a, b) => a.localeCompare(b))).toEqual(kitchenHandles);
    for (const b of mine.blocks) {
      expect(mine.scene.rooms[b.roomIndex!].name).toBe(KITCHEN);
      // cùng chỗ với file gốc
      expect(b).toEqual(before.blocks.find((x) => x.handle === b.handle));
    }
    expect(mine.scene.walls).toEqual(before.scene.walls);
    expect(mine.scene.wallSegments).toEqual(before.scene.wallSegments);
    expect(mine.scene.openings).toEqual(before.scene.openings);
    expect(mine.scene.rooms).toEqual(before.scene.rooms);
    expect(mine.scene.stairs).toEqual(before.scene.stairs);
  });

  it('UT_MemberRoomFile UTCID02 - upload lại đúng file đó (không sửa) → accepted rỗng, ignored rỗng (món phòng khác bị bỏ không tính là xóa)', async () => {
    const { h, v1, asMember } = await setup();
    const file = await h.roomUploads.downloadRoomFile(v1.version.id, asMember);

    const result = await h.roomUploads.uploadToDrafts(v1.version.id, asMember, uploaded(file.data, file.fileName));

    expect(result).toEqual({ accepted: [], ignored: [], drafts: [] });
  });

  it('UT_MemberRoomFile UTCID03 - dời 1 món trong phòng mình trên file đó → accepted 1 (MOVE), ignored rỗng', async () => {
    const { h, cad, v1, read, roomId, asMember } = await setup();
    const file = await h.roomUploads.downloadRoomFile(v1.version.id, asMember);
    const table = read(file.data).blocks.find((b) => b.handle === '213')!;
    const moved = cad.applyLayoutChanges(file.data, [
      {
        op: 'MOVE',
        handle: table.handle,
        blockName: table.blockName,
        insert: { x: table.insert.x + 100, y: table.insert.y },
        rotation: table.rotationDeg,
        scale: { x: table.xScale, y: table.yScale },
        layer: table.layer,
      },
    ])!;

    const result = await h.roomUploads.uploadToDrafts(v1.version.id, asMember, uploaded(moved.data, file.fileName));

    expect(result.accepted).toEqual([
      expect.objectContaining({ op: 'MOVE', handle: '213', roomId: roomId(KITCHEN), roomName: KITCHEN }),
    ]);
    expect(result.ignored).toEqual([]);
  });

  it('UT_MemberRoomFile UTCID04 - Member thêm món ở phòng khác trên file đó → vẫn vào ignored OUTSIDE_ASSIGNED_ROOMS', async () => {
    const { h, cad, v1, read, original, asMember } = await setup();
    const file = await h.roomUploads.downloadRoomFile(v1.version.id, asMember);
    const living = read(original).blocks.find((b) => b.handle === '201')!;
    const added = cad.applyLayoutChanges(file.data, [
      {
        op: 'ADD',
        handle: null,
        blockName: living.blockName,
        insert: living.insert,
        rotation: living.rotationDeg,
        scale: { x: living.xScale, y: living.yScale },
        layer: living.layer,
      },
    ])!;

    const result = await h.roomUploads.uploadToDrafts(v1.version.id, asMember, uploaded(added.data, file.fileName));

    expect(result.accepted).toEqual([]);
    expect(result.ignored).toEqual([
      expect.objectContaining({ blockName: living.blockName, reason: 'OUTSIDE_ASSIGNED_ROOMS', roomName: 'Living room' }),
    ]);
  });

  it('UT_MemberRoomFile UTCID05 - Lead nhận cả tầng (không lọc), cùng cách đặt tên', async () => {
    const { h, v1, original } = await setup();
    const file = await h.roomUploads.downloadRoomFile(v1.version.id, h.asLead);
    expect(file.data.equals(original)).toBe(true);
    expect(file.fileName).toBe('layout-v1-phong-cua-toi.dxf');
  });

  it('UT_MemberRoomFile UTCID06 - Member chưa được giao phòng nào → 403 ROOM_NOT_ASSIGNED', async () => {
    const { h, v1, asIdle } = await setup();
    const error = await caught(h.roomUploads.downloadRoomFile(v1.version.id, asIdle));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('ROOM_NOT_ASSIGNED');
  });

  it('UT_MemberRoomFile UTCID07 - Member tải DXF cả tầng (GET /design-versions/:id/file) → ForbiddenError DOWNLOAD_FORBIDDEN, reason USE_ROOM_FILE', async () => {
    const { h, v1, asMember, asIdle } = await setup();

    for (const actor of [asMember, asIdle]) {
      const error = await caught(h.designs.downloadFile(v1.version.id, actor));
      expect(error).toBeInstanceOf(ForbiddenError);
      expect(error.code).toBe('DOWNLOAD_FORBIDDEN');
      expect(error.details).toMatchObject({ projectId: h.project.id, reason: 'USE_ROOM_FILE' });
    }
  });

  it('UT_MemberRoomFile UTCID08 - Lead tải DXF cả tầng → trả file gốc; Member vẫn tải được room-file', async () => {
    const { h, v1, original, asMember } = await setup();

    const full = await h.designs.downloadFile(v1.version.id, h.asLead);
    expect(full.data.equals(original)).toBe(true);

    const mine = await h.roomUploads.downloadRoomFile(v1.version.id, asMember);
    expect(mine.fileName).toBe('layout-v1-phong-cua-toi.dxf');
    expect(mine.data.length).toBeGreaterThan(0);
  });
});
