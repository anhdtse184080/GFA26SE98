import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BusinessRuleError } from '../../../src/common/errors/index.js';
import type { RevisionType } from '../../../src/modules/designs/entities/design-version.entity.js';
import type { UploadLayoutInput } from '../../../src/modules/designs/design-uploads.service.js';
import { DxfCadFiles } from '../../../src/infrastructure/dxf-cad-files.js';
import { authOf, caught, makeUser, uploaded, uuid } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

/**
 * Lead gộp nháp DXF của Member (`POST /design-versions/:id/edits` với `roomDraftIds`, nháp có thay đổi vị trí): Lead
 * chọn MINOR / MAJOR như khi upload (không còn ép MAJOR). File thật `multi-designer/01-v1-tang-1.dxf`, Member được giao
 * Kitchen / dining, dời món 213 trong phòng.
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
  await h.uploads.uploadLayout(h.project.id, h.asLead, layout(), {
    files: [uploaded(original, '01-v1-tang-1.dxf')],
  });
  // v2 (MINOR): bản hiện tại do Lead upload, lần lưu kế tiếp phải chọn Minor / Major.
  const v2 = await h.uploads.uploadLayout(h.project.id, h.asLead, layout({ title: 'v2', revisionType: 'MINOR' }), {
    files: [uploaded(original, '01-v1-tang-1.dxf')],
  });
  const member = makeUser('DESIGNER', { fullName: 'Member B' });
  h.members.isMember.mockImplementation((_p, uid) => Promise.resolve(uid === member.id));
  h.members.findAssignedRoomIds.mockImplementation((_p, uid) =>
    Promise.resolve(uid === member.id ? [roomId(KITCHEN)] : []),
  );
  const asMember = authOf(member);
  const file = await h.roomUploads.downloadRoomFile(v2.version.id, asMember);
  const table = cad.readDxf(file.data, { wallHeight: 2.7 })!.blocks.find((b) => b.handle === '213')!;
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
  const result = await h.roomUploads.uploadToDrafts(v2.version.id, asMember, uploaded(moved.data, file.fileName));
  expect(result.accepted).toHaveLength(1);
  await h.rooms.markDraftReady(v2.version.id, roomId(KITCHEN), asMember);
  const draft = [...h.draftStore.values()].find((d) => d.designVersionId === v2.version.id)!;
  const merge = (revisionType: RevisionType | null) =>
    h.designProducts.saveEdit(v2.version.id, h.asLead, {
      title: 'Gộp nháp bếp',
      description: null,
      revisionType,
      selections: [],
      overrides: [],
      chooseAllRemaining: false,
      addressedCommentIds: [],
      roomDraftIds: [draft.id],
      overBudgetReason: null,
    });
  const limit = async () => (await h.designs.listVersions(h.project.id, h.asLead, 'LAYOUT_2D')).revisionLimit;
  return { h, v2, draft, merge, limit };
}

describe('UT_MergeLayoutDraftRevision', () => {
  it('UT_MergeLayoutDraftRevision UTCID01 - gộp nháp có thay đổi vị trí, gửi MINOR → version MINOR, không tính lượt Major', async () => {
    const { h, draft, merge, limit } = await setup();
    h.contract.maxRevisionsPerStage = 2;
    const before = await limit();

    const saved = await merge('MINOR');

    expect(saved.version).toMatchObject({ versionNo: 3, revisionType: 'MINOR', sourceType: 'UPLOAD' });
    expect(saved.layoutMerge).not.toBeNull();
    expect(h.draftStore.has(draft.id)).toBe(false);
    expect(await limit()).toEqual(before);
  });

  it('UT_MergeLayoutDraftRevision UTCID02 - gửi MAJOR → version MAJOR, tính 1 lượt', async () => {
    const { h, merge, limit } = await setup();
    h.contract.maxRevisionsPerStage = 2;
    const before = await limit();

    const saved = await merge('MAJOR');

    expect(saved.version.revisionType).toBe('MAJOR');
    expect((await limit()).remaining).toBe(before.remaining - 1);
  });

  it('UT_MergeLayoutDraftRevision UTCID03 - không gửi revisionType → 422 REVISION_TYPE_REQUIRED, nháp giữ nguyên', async () => {
    const { h, v2, draft, merge } = await setup();

    const error = await caught(merge(null));

    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('REVISION_TYPE_REQUIRED');
    expect(h.draftStore.has(draft.id)).toBe(true);
    expect(h.stageOf('LAYOUT_2D').at(-1)!.id).toBe(v2.version.id);
  });

  it('UT_MergeLayoutDraftRevision UTCID04 - hết lượt Major + MAJOR → 422 REVISION_LIMIT_REACHED', async () => {
    const { h, v2, draft, merge } = await setup();
    h.contract.maxRevisionsPerStage = 0;

    const error = await caught(merge('MAJOR'));

    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('REVISION_LIMIT_REACHED');
    expect(h.draftStore.has(draft.id)).toBe(true);
    expect(h.stageOf('LAYOUT_2D').at(-1)!.id).toBe(v2.version.id);
  });

  it('UT_MergeLayoutDraftRevision UTCID05 - hết lượt Major + MINOR → vẫn lưu được', async () => {
    const { h, draft, merge } = await setup();
    h.contract.maxRevisionsPerStage = 0;

    const saved = await merge('MINOR');

    expect(saved.version).toMatchObject({ versionNo: 3, revisionType: 'MINOR' });
    expect(h.draftStore.has(draft.id)).toBe(false);
  });
});
