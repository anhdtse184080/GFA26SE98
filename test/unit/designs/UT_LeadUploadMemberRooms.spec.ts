import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CadDrawing } from '../../../src/common/ports/cad-files.js';
import type { UploadLayoutInput } from '../../../src/modules/designs/design-uploads.service.js';
import { DxfCadFiles } from '../../../src/infrastructure/dxf-cad-files.js';
import { authOf, makeUser, uploaded, uuid } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

/**
 * Lead upload DXF khi có phòng đang giao cho Member: dùng bộ file thật `test/fixtures/multi-designer` (nhà phố tầng 1,
 * giữ handle giữa các file) và `DxfCadFiles` thật. Tầng 1 có 4 phòng: Living room, Stair hall, Kitchen / dining, WC.
 * - 01: bản 2D đầu.
 * - 02 (Member B): dời sofa 201 + bàn trà 202 (Living room), thêm chậu cây 2EA ở Kitchen / dining.
 * - 05 (Lead): dời chậu rửa 21E (WC), thêm chậu cây 2EA ở Stair hall.
 * - 06 (Lead): dời bàn ăn 213 trong Kitchen / dining.
 */
const fixture = (name: string) =>
  readFileSync(new URL(`../../fixtures/multi-designer/${name}`, import.meta.url));

const layout = (overrides: Partial<UploadLayoutInput> = {}): UploadLayoutInput => ({
  title: 'Mặt bằng',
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
  // mỗi tên phòng một id (harness mặc định trả cùng một id cho mọi phòng của tầng)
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
  const v1 = await h.uploads.uploadLayout(h.project.id, h.asLead, layout({ title: 'v1' }), {
    files: [uploaded(fixture('01-v1-tang-1.dxf'), '01-v1-tang-1.dxf')],
  });
  const member = makeUser('DESIGNER', { fullName: 'Member B' });
  h.members.isMember.mockImplementation((_p, uid) => Promise.resolve(uid === member.id));
  h.members.findAssignedRoomIds.mockImplementation((_p, uid) =>
    Promise.resolve(uid === member.id ? [roomId(KITCHEN)] : []),
  );
  h.members.findAssignments.mockResolvedValue([
    { projectId: h.project.id, roomId: roomId(KITCHEN), designerId: member.id, designer: { user: member } } as never,
  ]);
  const floorId = h.floors[0].id;
  const elementsOf = (versionId: string) =>
    [...h.elementStore.values()].filter((e) => e.designVersionId === versionId);
  const at = (versionId: string, handle: string) =>
    elementsOf(versionId).find((e) => e.dxfHandle === handle)?.position ?? null;
  /** File DRAWING_2D đã lưu của version, đọc lại bằng DxfCadFiles. */
  const savedDrawing = async (versionId: string): Promise<{ data: Buffer; drawing: CadDrawing }> => {
    const asset = [...h.assetStore.values()].find(
      (a) => a.designVersionId === versionId && a.assetType === 'DRAWING_2D',
    )!;
    const data = (await h.storage.read(asset.fileKey))!;
    return { data, drawing: cad.readDxf(data, { wallHeight: 2.7 })! };
  };
  const leadUpload = (file: Buffer, name: string) =>
    h.uploads.uploadLayout(h.project.id, h.asLead, layout({ title: 'v2', revisionType: 'MINOR' }), {
      files: [uploaded(file, name)],
    });
  return { h, cad, v1, member, asMember: authOf(member), roomId, floorId, elementsOf, at, savedDrawing, leadUpload };
}

describe('UT_LeadUploadMemberRooms', () => {
  it('UT_LeadUploadMemberRooms UTCID01 - Kitchen giao cho Member B, Lead upload 06 (dời bàn ăn) → tạo version, bàn ăn KHÔNG dời, ignoredChanges 1 dòng; nháp Member còn nguyên', async () => {
    const { h, v1, member, asMember, roomId, floorId, at, savedDrawing, leadUpload } = await setup();
    // Member B có nháp ở Kitchen (thêm chậu cây 2EA từ file 02; thay đổi ở Living room bị bỏ qua vì không được giao)
    const memberUpload = await h.roomUploads.uploadToDrafts(
      v1.version.id,
      asMember,
      uploaded(fixture('02-member-b-tang-1.dxf'), '02-member-b-tang-1.dxf'),
    );
    expect(memberUpload.accepted).toEqual([
      expect.objectContaining({ op: 'ADD', handle: '2EA', roomId: roomId(KITCHEN) }),
    ]);
    const tableBefore = at(v1.version.id, '213');

    const v2 = await leadUpload(fixture('06-lead-dung-phong-member-tang-1.dxf'), '06.dxf');

    expect(v2.version).toMatchObject({ versionNo: 2, status: 'SUBMITTED', sourceType: 'UPLOAD' });
    expect(v2.ignoredChanges).toEqual([
      {
        floorId,
        roomId: roomId(KITCHEN),
        roomName: KITCHEN,
        memberId: member.id,
        memberName: 'Member B',
        op: 'MOVE',
        handle: '213',
        blockName: 'DINING_TABLE-0001',
        reason: 'ROOM_ASSIGNED_TO_MEMBER',
      },
    ]);
    expect(at(v2.version.id, '213')).toEqual(tableBefore);
    // file lưu của version mới: bàn ăn ở đúng chỗ cũ (như file 01)
    const saved = await savedDrawing(v2.version.id);
    const v1File = await savedDrawing(v1.version.id);
    const table = (d: CadDrawing) => d.blocks.find((b) => b.handle === '213')!.insert;
    expect(table(saved.drawing)).toEqual(table(v1File.drawing));
    // nháp của Member chuyển sang version mới, thay đổi vẫn còn
    const drafts = [...h.draftStore.values()];
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ designVersionId: v2.version.id, roomId: roomId(KITCHEN), designerId: member.id });
    expect(drafts[0].layoutChanges).toEqual([expect.objectContaining({ op: 'ADD', handle: '2EA' })]);
    expect(drafts[0].changes.droppedChanges).toEqual([]);
  });

  it('UT_LeadUploadMemberRooms UTCID02 - Kitchen giao cho Member, Lead upload 05 (chỉ đổi WC và Stair hall) → nhận cả 2 thay đổi, file lưu nguyên như Lead upload', async () => {
    const { v1, at, savedDrawing, leadUpload, roomId, elementsOf } = await setup();
    const file = fixture('05-lead-v2-tang-1.dxf');

    const v2 = await leadUpload(file, '05.dxf');

    expect(v2.ignoredChanges).toEqual([]);
    expect(at(v2.version.id, '21E')).not.toEqual(at(v1.version.id, '21E'));
    const plant = elementsOf(v2.version.id).find((e) => e.dxfHandle === '2EA');
    expect(plant).toMatchObject({ blockName: 'PLANT-0001', roomId: roomId('Stair hall') });
    expect((await savedDrawing(v2.version.id)).data.equals(file)).toBe(true);
  });

  it('UT_LeadUploadMemberRooms UTCID03 - Kitchen giao cho Member, Lead upload file có chậu cây ở Kitchen + đổi Living room → Living room nhận, chậu cây bị bỏ qua', async () => {
    const { v1, at, elementsOf, savedDrawing, leadUpload, roomId } = await setup();

    const v2 = await leadUpload(fixture('02-member-b-tang-1.dxf'), '02.dxf');

    expect(v2.ignoredChanges).toEqual([
      expect.objectContaining({
        roomId: roomId(KITCHEN),
        roomName: KITCHEN,
        memberName: 'Member B',
        op: 'ADD',
        handle: '2EA',
        blockName: 'PLANT-0001',
      }),
    ]);
    expect(at(v2.version.id, '201')).not.toEqual(at(v1.version.id, '201'));
    expect(at(v2.version.id, '202')).not.toEqual(at(v1.version.id, '202'));
    expect(elementsOf(v2.version.id).some((e) => e.dxfHandle === '2EA')).toBe(false);
    expect((await savedDrawing(v2.version.id)).drawing.blocks.some((b) => b.handle === '2EA')).toBe(false);
    expect(elementsOf(v2.version.id)).toHaveLength(elementsOf(v1.version.id).length);
  });

  it('UT_LeadUploadMemberRooms UTCID04 - Lead xóa bàn ăn (Kitchen của Member) + dời chậu rửa WC → bàn ăn được thêm lại đúng handle, đúng chỗ; WC nhận', async () => {
    const { cad, v1, at, elementsOf, leadUpload, roomId } = await setup();
    const v1File = fixture('01-v1-tang-1.dxf');
    const table = cad.readDxf(v1File, { wallHeight: 2.7 })!.blocks.find((b) => b.handle === '213')!;
    const basin = cad.readDxf(v1File, { wallHeight: 2.7 })!.blocks.find((b) => b.handle === '21E')!;
    const place = (b: typeof table) => ({
      handle: b.handle,
      blockName: b.blockName,
      layer: b.layer,
      insert: b.insert,
      rotation: b.rotationDeg,
      scale: { x: b.xScale, y: b.yScale },
    });
    const leadFile = cad.applyLayoutChanges(v1File, [
      { op: 'DELETE', ...place(table) },
      { op: 'MOVE', ...place(basin), insert: { x: basin.insert.x + 300, y: basin.insert.y } },
    ])!.data;

    const v2 = await leadUpload(leadFile, 'lead.dxf');

    expect(v2.ignoredChanges).toEqual([
      expect.objectContaining({ roomId: roomId(KITCHEN), op: 'DELETE', handle: '213', blockName: 'DINING_TABLE-0001' }),
    ]);
    expect(at(v2.version.id, '213')).toEqual(at(v1.version.id, '213'));
    expect(elementsOf(v2.version.id).find((e) => e.dxfHandle === '213')!.roomId).toBe(roomId(KITCHEN));
    expect(at(v2.version.id, '21E')).not.toEqual(at(v1.version.id, '21E'));
  });

  it('UT_LeadUploadMemberRooms UTCID05 - không phòng nào giao cho Member → nhận nguyên file 06 (bàn ăn dời), ignoredChanges rỗng', async () => {
    const { h, v1, at, leadUpload } = await setup();
    h.members.findAssignments.mockResolvedValue([]);
    const file = fixture('06-lead-dung-phong-member-tang-1.dxf');

    const v2 = await leadUpload(file, '06.dxf');

    expect(v2.ignoredChanges).toEqual([]);
    expect(at(v2.version.id, '213')).not.toEqual(at(v1.version.id, '213'));
  });

  it('UT_LeadUploadMemberRooms UTCID06 - bản 2D đầu tiên → không kiểm phòng Member, ignoredChanges rỗng', async () => {
    const { v1 } = await setup();

    expect(v1.ignoredChanges).toEqual([]);
    expect(v1.version.versionNo).toBe(1);
  });
});
