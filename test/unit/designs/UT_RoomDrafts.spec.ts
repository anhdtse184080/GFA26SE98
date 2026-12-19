import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
} from '../../../src/common/errors/index.js';
import type { SaveEditInput } from '../../../src/modules/designs/design-products.service.js';
import {
  RoomEditDraft,
  type RoomDraftChanges,
} from '../../../src/modules/designs/entities/room-edit-draft.entity.js';
import { authOf, build, caught, makeUser, uuid } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

/**
 * Giai đoạn chọn sản phẩm; nhà 2 tầng (mỗi tầng 1 phòng). Member được giao phòng tầng 1, phòng tầng 2 không giao.
 */
async function setup() {
  const h = await createDesignsHarness({ projectStatus: 'PRODUCT_SELECTION', floors: 2 });
  h.milestone('LAYOUT_2D').status = 'PAID';
  const [f1, f2] = h.floors;
  const room1 = h.roomIdByFloor.get(f1.id)!;
  const room2 = h.roomIdByFloor.get(f2.id)!;
  const categoryId = uuid();
  const v1 = h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT' });
  const sofa = h.addElement(v1, { categoryId, floorId: f1.id, roomId: room1, dxfHandle: 'S1' });
  const bed = h.addElement(v1, { categoryId, floorId: f2.id, roomId: room2, dxfHandle: 'B1' });
  const product = h.addProduct({ categoryId, blockCode: 'SOFA-A', price: '5000000.00' } as never);
  const member = makeUser('DESIGNER');
  h.members.isMember.mockImplementation((_p, uid) => Promise.resolve(uid === member.id));
  h.members.findAssignedRoomIds.mockImplementation((_p, uid) =>
    Promise.resolve(uid === member.id ? [room1] : []),
  );
  h.members.findAssignments.mockResolvedValue([
    { projectId: h.project.id, roomId: room1, designerId: member.id } as never,
  ]);
  const addDraft = (status: 'DRAFT' | 'READY', changes: Partial<RoomDraftChanges> = {}) => {
    const d = build(RoomEditDraft, {
      id: uuid(),
      designVersionId: v1.id,
      roomId: room1,
      designerId: member.id,
      status,
      sourceFileKey: null,
      changes: {
        selections: [{ elementId: sofa.id, productId: product.id, baseProductId: null }],
        overrides: [],
        addressedCommentIds: [],
        droppedChanges: [],
        layoutChanges: [],
        lastUpload: null,
        ...changes,
      },
      updatedAt: h.clock.now(),
    });
    h.draftStore.set(d.id, d);
    return d;
  };
  return { h, v1, sofa, bed, product, member, asMember: authOf(member), room1, room2, addDraft };
}

const merge = (overrides: Partial<SaveEditInput> = {}): SaveEditInput => ({
  title: 'Gộp nháp',
  description: null,
  revisionType: 'MINOR',
  selections: [],
  overrides: [],
  chooseAllRemaining: false,
  addressedCommentIds: [],
  roomDraftIds: [],
  overBudgetReason: null,
  ...overrides,
});

describe('UT_RoomDrafts', () => {
  it('UT_RoomDrafts UTCID01 - Member lưu nháp cho phòng được giao → nháp DRAFT', async () => {
    const { h, v1, sofa, product, member, asMember, room1 } = await setup();
    const draft = await h.rooms.saveDraft(v1.id, room1, asMember, {
      selections: [{ elementId: sofa.id, productId: product.id }],
      overrides: [],
      addressedCommentIds: [],
    });
    expect(draft).toMatchObject({ designVersionId: v1.id, roomId: room1, designerId: member.id, status: 'DRAFT' });
    expect(draft.changes.selections).toEqual([{ elementId: sofa.id, productId: product.id, baseProductId: null }]);
    expect(h.draftStore.size).toBe(1);
    // Không tạo version mới.
    expect(h.stageOf('RENDER_3D')).toHaveLength(1);
  });

  it('UT_RoomDrafts UTCID02 - Member lưu nháp cho phòng không được giao → ForbiddenError ROOM_NOT_ASSIGNED', async () => {
    const { h, v1, bed, product, asMember, room2 } = await setup();
    const error = await caught(
      h.rooms.saveDraft(v1.id, room2, asMember, {
        selections: [{ elementId: bed.id, productId: product.id }],
        overrides: [],
        addressedCommentIds: [],
      }),
    );
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('ROOM_NOT_ASSIGNED');
    expect(h.draftStore.size).toBe(0);
  });

  it('UT_RoomDrafts UTCID03 - đánh dấu nháp READY → READY', async () => {
    const { h, v1, asMember, room1, addDraft } = await setup();
    const draft = addDraft('DRAFT');
    const ready = await h.rooms.markDraftReady(v1.id, room1, asMember);
    expect(ready.id).toBe(draft.id);
    expect(ready.status).toBe('READY');
  });

  it('UT_RoomDrafts UTCID04 - Lead gộp nháp READY → version mới chứa thay đổi của nháp; nháp bị xóa', async () => {
    const { h, v1, sofa, product, member, addDraft } = await setup();
    const draft = addDraft('READY');

    const saved = await h.designProducts.saveEdit(v1.id, h.asLead, merge({ roomDraftIds: [draft.id] }));

    expect(saved.version).toMatchObject({ versionNo: 2, parentVersionId: v1.id, sourceType: 'EDIT' });
    const merged = saved.elements.find((e) => e.dxfHandle === sofa.dxfHandle)!;
    expect(merged.selection).toMatchObject({ productId: product.id, selectedById: member.id });
    expect(h.draftStore.has(draft.id)).toBe(false);
    expect(v1.status).toBe('SUPERSEDED');
  });

  it('UT_RoomDrafts UTCID05 - gộp nháp chưa READY → BusinessRuleError ROOM_DRAFT_NOT_READY', async () => {
    const { h, v1, addDraft } = await setup();
    const draft = addDraft('DRAFT');
    const error = await caught(h.designProducts.saveEdit(v1.id, h.asLead, merge({ roomDraftIds: [draft.id] })));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('ROOM_DRAFT_NOT_READY');
    expect(h.draftStore.has(draft.id)).toBe(true);
    expect(v1.status).toBe('SUBMITTED');
  });

  it('UT_RoomDrafts UTCID06 - Lead sửa món cũng có trong nháp đang gộp → ConflictError ROOM_DRAFT_CONFLICT', async () => {
    const { h, v1, sofa, product, addDraft } = await setup();
    const draft = addDraft('READY');
    // Phòng đã thu hồi khỏi Member (không còn assignment) nhưng nháp READY vẫn còn: Lead sửa trùng món.
    h.members.findAssignments.mockResolvedValue([]);
    const error = await caught(
      h.designProducts.saveEdit(
        v1.id,
        h.asLead,
        merge({ roomDraftIds: [draft.id], selections: [{ elementId: sofa.id, productId: product.id }] }),
      ),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('ROOM_DRAFT_CONFLICT');
    expect(error.details).toMatchObject({ elementIds: [sofa.id] });
  });

  it('UT_RoomDrafts UTCID07 - nháp đổi trong lúc gộp (có thay đổi vị trí mới) → ConflictError ROOM_DRAFT_CHANGED', async () => {
    const { h, v1, sofa, addDraft } = await setup();
    const draft = addDraft('READY', {
      layoutChanges: [
        { op: 'MOVE', floorId: sofa.floorId!, handle: sofa.dxfHandle, x: 2, y: 2, rotationDeg: 0 } as never,
      ],
    });
    // Lần đọc trước transaction (prepareLayoutMerge): nháp chưa có thay đổi vị trí; Member upload DXF ngay sau đó.
    const before = Object.assign(Object.create(RoomEditDraft.prototype) as RoomEditDraft, draft, {
      changes: { ...draft.changes, layoutChanges: [] },
    });
    h.drafts.findByIds.mockImplementationOnce(() => Promise.resolve([before]));

    const error = await caught(h.designProducts.saveEdit(v1.id, h.asLead, merge({ roomDraftIds: [draft.id] })));
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('ROOM_DRAFT_CHANGED');
    expect(v1.status).toBe('SUBMITTED');
    expect(h.stageOf('RENDER_3D')).toHaveLength(1);
  });
});
