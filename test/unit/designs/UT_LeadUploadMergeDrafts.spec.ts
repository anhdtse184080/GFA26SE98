import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BadRequestError, BusinessRuleError, ConflictError } from '../../../src/common/errors/index.js';
import type { CadDrawing } from '../../../src/common/ports/cad-files.js';
import type { UploadLayoutInput } from '../../../src/modules/designs/design-uploads.service.js';
import { DxfCadFiles } from '../../../src/infrastructure/dxf-cad-files.js';
import { authOf, caught, makeUser, uploaded, uuid } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

/**
 * Lead upload DXF kèm `roomDraftIds`: nháp READY của Member gộp luôn vào cùng version (không cần gộp riêng qua edits).
 * File thật `multi-designer/01-v1-tang-1.dxf`; Member được giao Kitchen / dining, nháp dời món 213; Lead dời món 201
 * (Living room, phòng của Lead).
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

/** Dời block `handle` sang phải 100 đơn vị bản vẽ. */
function moveBlock(cad: DxfCadFiles, data: Buffer, handle: string): Buffer {
  const block = cad.readDxf(data, { wallHeight: 2.7 })!.blocks.find((b) => b.handle === handle)!;
  return cad.applyLayoutChanges(data, [
    {
      op: 'MOVE',
      handle: block.handle,
      blockName: block.blockName,
      insert: { x: block.insert.x + 100, y: block.insert.y },
      rotation: block.rotationDeg,
      scale: { x: block.xScale, y: block.yScale },
      layer: block.layer,
    },
  ])!.data;
}

async function setup({ ready = true } = {}) {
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
  h.members.isMember.mockImplementation((_p, uid) => Promise.resolve(uid === member.id));
  h.members.findAssignedRoomIds.mockImplementation((_p, uid) =>
    Promise.resolve(uid === member.id ? [roomId(KITCHEN)] : []),
  );
  const asMember = authOf(member);
  const file = await h.roomUploads.downloadRoomFile(v1.version.id, asMember);
  const result = await h.roomUploads.uploadToDrafts(
    v1.version.id,
    asMember,
    uploaded(moveBlock(cad, file.data, '213'), file.fileName),
  );
  expect(result.accepted).toHaveLength(1);
  if (ready) await h.rooms.markDraftReady(v1.version.id, roomId(KITCHEN), asMember);
  const draft = [...h.draftStore.values()].find((d) => d.designVersionId === v1.version.id)!;
  const leadFile = moveBlock(cad, original, '201');
  const upload = (roomDraftIds?: string[]) =>
    h.uploads.uploadLayout(h.project.id, h.asLead, layout({ title: 'v2', revisionType: 'MINOR', roomDraftIds }), {
      files: [uploaded(leadFile, 'lead-v2.dxf')],
    });
  const positionOf = (versionId: string, handle: string) =>
    [...h.elementStore.values()].find((e) => e.designVersionId === versionId && e.dxfHandle === handle)!.position;
  const savedDrawing = async (versionId: string): Promise<CadDrawing> => {
    const asset = (await h.versions.findDrawings(versionId))[0];
    return cad.readDxf((await h.storage.read(asset.fileKey))!, { wallHeight: 2.7 })!;
  };
  return { h, v1, draft, upload, positionOf, savedDrawing, roomId };
}

describe('UT_LeadUploadMergeDrafts', () => {
  it('UT_LeadUploadMergeDrafts UTCID01 - upload + 1 nháp READY → 1 version có cả thay đổi Lead lẫn Member; nháp đã gộp, comment trong nháp ADDRESSED', async () => {
    const { h, v1, draft, upload, positionOf, savedDrawing } = await setup();
    const parent = h.stageOf('LAYOUT_2D').at(-1)!;
    const comment = h.addComment(parent);
    draft.changes = { ...draft.changes, addressedCommentIds: [comment.id] };

    const result = await upload([draft.id]);

    const layouts = h.stageOf('LAYOUT_2D');
    expect(layouts).toHaveLength(2);
    expect(result.version).toMatchObject({ versionNo: 2, revisionType: 'MINOR', sourceType: 'UPLOAD' });
    const id = result.version.id;
    expect(positionOf(id, '201')).not.toEqual(positionOf(v1.version.id, '201'));
    expect(positionOf(id, '213')).not.toEqual(positionOf(v1.version.id, '213'));
    expect(positionOf(id, '214')).toEqual(positionOf(v1.version.id, '214'));
    // file lưu của version mới cũng có cả hai thay đổi
    const before = await savedDrawing(v1.version.id);
    const after = await savedDrawing(id);
    for (const handle of ['201', '213']) {
      const x = (d: CadDrawing) => d.blocks.find((b) => b.handle === handle)!.insert.x;
      expect(x(after)).toBeCloseTo(x(before) + 100);
    }
    expect(result.mergedDraftIds).toEqual([draft.id]);
    expect(result.layoutMerge).toEqual({ addedHandles: [], skipped: [] });
    expect(result.ignoredChanges).toEqual([]);
    expect(h.draftStore.has(draft.id)).toBe(false);
    expect([...h.draftStore.values()].filter((d) => d.designVersionId === id)).toEqual([]);
    expect(h.commentStore.get(comment.id)).toMatchObject({ status: 'ADDRESSED', addressedInVersionId: id });
  });

  it('UT_LeadUploadMergeDrafts UTCID02 - không gửi roomDraftIds → như cũ: nháp chuyển sang version mới, món 213 giữ chỗ cũ', async () => {
    const { h, v1, draft, upload, positionOf } = await setup();

    const result = await upload();

    const id = result.version.id;
    expect(result.mergedDraftIds).toEqual([]);
    expect(result.layoutMerge).toBeNull();
    expect(positionOf(id, '201')).not.toEqual(positionOf(v1.version.id, '201'));
    expect(positionOf(id, '213')).toEqual(positionOf(v1.version.id, '213'));
    expect(h.draftStore.get(draft.id)).toMatchObject({ designVersionId: id, status: 'DRAFT' });
  });

  it('UT_LeadUploadMergeDrafts UTCID03 - nháp đổi trong lúc gộp → 409 ROOM_DRAFT_CHANGED, không tạo version, nháp giữ nguyên', async () => {
    const { h, v1, draft, upload } = await setup();
    // lúc áp nháp lên file (ngoài transaction) đọc được bản cũ của nháp
    const stale = Object.assign(Object.create(Object.getPrototypeOf(draft) as object) as typeof draft, draft, {
      updatedAt: new Date(draft.updatedAt.getTime() - 60_000),
    });
    h.drafts.findByIds.mockImplementationOnce(() => Promise.resolve([stale]));

    const error = await caught(upload([draft.id]));

    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('ROOM_DRAFT_CHANGED');
    expect(h.stageOf('LAYOUT_2D').map((v) => v.id)).toEqual([v1.version.id]);
    expect(h.draftStore.get(draft.id)).toMatchObject({ designVersionId: v1.version.id, status: 'READY' });
  });

  it('UT_LeadUploadMergeDrafts UTCID04 - nháp không thuộc bản hiện tại → 400 INVALID_ROOM_DRAFTS, không tạo version', async () => {
    const { h, v1, upload } = await setup();
    const error = await caught(upload([uuid()]));
    expect(error).toBeInstanceOf(BadRequestError);
    expect(error.code).toBe('INVALID_ROOM_DRAFTS');
    expect(h.stageOf('LAYOUT_2D').map((v) => v.id)).toEqual([v1.version.id]);
  });

  it('UT_LeadUploadMergeDrafts UTCID05 - nháp chưa READY → 422 ROOM_DRAFT_NOT_READY', async () => {
    const { h, v1, draft, upload } = await setup({ ready: false });
    const error = await caught(upload([draft.id]));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('ROOM_DRAFT_NOT_READY');
    expect(h.stageOf('LAYOUT_2D').map((v) => v.id)).toEqual([v1.version.id]);
    expect(h.draftStore.has(draft.id)).toBe(true);
  });
});
