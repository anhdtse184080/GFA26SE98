import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  RequestValidationError,
} from '../../../src/common/errors/index.js';
import type {
  CadBlock,
  CadOpening,
  CadScene,
  PlanPoint,
} from '../../../src/common/ports/cad-files.js';
import type { UploadLayoutInput } from '../../../src/modules/designs/design-uploads.service.js';
import { DesignVersion } from '../../../src/modules/designs/entities/design-version.entity.js';
import { authOf, caught, makeUser, uploaded } from '../../helpers/index.js';
import { block, createDesignsHarness, drawing } from './designs-harness.js';

const MB = 1024 * 1024;

const layout = (overrides: Partial<UploadLayoutInput> = {}): UploadLayoutInput => ({
  title: 'Mặt bằng v1',
  description: null,
  revisionType: null,
  addressedCommentIds: [],
  ...overrides,
});

async function withConcept(floors = 1) {
  const h = await createDesignsHarness({ floors });
  h.addVersion({ versionType: 'CONCEPT', status: 'APPROVED', sceneJson: null });
  return h;
}

describe('UT_UploadDxfVersion', () => {
  it('UT_UploadDxfVersion UTCID01 - đã chọn concept, Lead, DXF hợp lệ cho tầng 1 → version LAYOUT_2D mới có scene JSON và món; món theo khóa (tầng, handle)', async () => {
    const h = await withConcept();
    h.catalog.findActiveCategoryIdsByCodes.mockResolvedValue(new Map([['SOFA', 'cat-sofa']]));
    const file = h.cad.register('DXF-1', drawing([block({ handle: 'A1' }), block({ handle: 'B2', blockName: 'BED-01', x: 3, y: 3 })]));

    const detail = await h.uploads.uploadLayout(h.project.id, h.asLead, layout(), { files: [uploaded(file, 'tang1.dxf')] });

    expect(detail.version).toMatchObject({
      versionType: 'LAYOUT_2D',
      versionNo: 1,
      status: 'SUBMITTED',
      sourceType: 'UPLOAD',
      revisionType: null,
    });
    const concept = h.stageOf('CONCEPT')[0];
    expect(detail.version.parentVersionId).toBe(concept.id);
    expect(detail.version.sceneJson!.floors).toHaveLength(1);
    expect(detail.version.sceneJson!.floors[0].floorId).toBe(h.floors[0].id);
    expect(detail.elements.map((e) => [e.floorId, e.dxfHandle])).toEqual([
      [h.floors[0].id, 'A1'],
      [h.floors[0].id, 'B2'],
    ]);
    expect(detail.elements[0].categoryId).toBe('cat-sofa');
    expect(detail.elements[0].roomId).toBe(h.roomIdByFloor.get(h.floors[0].id));
    // Hạn duyệt của đợt LAYOUT_2D được ghi, khách nhận email.
    expect(h.milestone('LAYOUT_2D').reviewDeadline).toEqual(new Date(h.clock.now().getTime() + 7 * 86_400_000));
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(1);
  });

  it('UT_UploadDxfVersion UTCID02 - nhà 2 tầng, chỉ upload tầng 2 → tầng 1 chép từ version trước', async () => {
    const h = await withConcept(2);
    const [f1, f2] = h.floors;
    const v1 = h.addVersion({ versionType: 'LAYOUT_2D' });
    const kept = h.addElement(v1, { floorId: f1.id, dxfHandle: 'K1', roomId: h.roomIdByFloor.get(f1.id) });
    h.addElement(v1, { floorId: f2.id, dxfHandle: 'OLD2', roomId: h.roomIdByFloor.get(f2.id) });
    const drawing1 = h.addDrawingAsset(v1, f1, 'DXF-F1');
    h.addDrawingAsset(v1, f2, 'DXF-F2-OLD');
    const file = h.cad.register('DXF-F2-NEW', drawing([block({ handle: 'N1' })]));

    const detail = await h.uploads.uploadLayout(
      h.project.id,
      h.asLead,
      layout({ title: 'Sửa tầng 2', revisionType: 'MINOR', floors: [{ floorId: f2.id }] }),
      { files: [uploaded(file, 'tang2.dxf')] },
    );

    expect(detail.version.versionNo).toBe(2);
    expect(v1.status).toBe('SUPERSEDED');
    const byFloor = (floorId: string) => detail.elements.filter((e) => e.floorId === floorId).map((e) => e.dxfHandle);
    expect(byFloor(f1.id)).toEqual([kept.dxfHandle]);
    expect(byFloor(f2.id)).toEqual(['N1']);
    const drawings = [...h.assetStore.values()].filter((a) => a.designVersionId === detail.version.id);
    // File tầng 1 dùng lại khóa cũ; tầng 2 là file mới.
    expect(drawings.find((a) => a.floorId === f1.id)!.fileKey).toBe(drawing1.fileKey);
    expect(drawings.find((a) => a.floorId === f2.id)!.fileName).toBe('tang2.dxf');
    expect(detail.version.sceneJson!.floors.map((f) => f.floorId)).toEqual([f1.id, f2.id]);
  });

  it('UT_UploadDxfVersion UTCID03 - chưa chọn concept → BusinessRuleError CONCEPT_NOT_APPROVED', async () => {
    const h = await createDesignsHarness();
    h.addVersion({ versionType: 'CONCEPT', status: 'SUBMITTED', sceneJson: null });
    const file = h.cad.register('DXF-1', drawing([block()]));
    const error = await caught(
      h.uploads.uploadLayout(h.project.id, h.asLead, layout(), { files: [uploaded(file, 'a.dxf')] }),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('CONCEPT_NOT_APPROVED');
    expect(h.storage.keys().filter((k) => k.startsWith('projects/'))).toHaveLength(0);
  });

  it('UT_UploadDxfVersion UTCID04 - file không phải DXF / không đọc được → bị chặn (code thật RequestValidationError 400, không có mã INVALID_DXF)', async () => {
    const h = await withConcept();
    const error = await caught(
      h.uploads.uploadLayout(h.project.id, h.asLead, layout(), {
        files: [uploaded(Buffer.from('not a dxf'), 'a.dxf')],
      }),
    );
    // Excel ghi BusinessRuleError INVALID_DXF; code thật invalidDxfFile() = RequestValidationError field files.
    expect(error).toBeInstanceOf(RequestValidationError);
    expect(JSON.stringify(error.details)).toContain('files');
    expect(h.stageOf('LAYOUT_2D')).toHaveLength(0);
  });

  it('UT_UploadDxfVersion UTCID05 - file đúng 10 MB (biên theo Excel; giới hạn thật 20 MB) → tạo version', async () => {
    const h = await withConcept();
    const content = 'X'.repeat(10 * MB);
    const file = h.cad.register(content, drawing([block()]));
    const detail = await h.uploads.uploadLayout(h.project.id, h.asLead, layout(), { files: [uploaded(file, 'big.dxf')] });
    expect(detail.version.status).toBe('SUBMITTED');
    const asset = [...h.assetStore.values()].find((a) => a.designVersionId === detail.version.id)!;
    expect(asset.sizeBytes).toBe(String(10 * MB));
  });

  it('UT_UploadDxfVersion UTCID06 - người gọi là Member → ForbiddenError NOT_PROJECT_DESIGNER', async () => {
    const h = await withConcept();
    const member = makeUser('DESIGNER');
    h.members.isMember.mockResolvedValue(true);
    const file = h.cad.register('DXF-1', drawing([block()]));
    const error = await caught(
      h.uploads.uploadLayout(h.project.id, authOf(member), layout(), { files: [uploaded(file, 'a.dxf')] }),
    );
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('NOT_PROJECT_DESIGNER');
  });

  it('UT_UploadDxfVersion UTCID07 - tên block không nhận ra → món lưu với category null (Chưa xác định)', async () => {
    const h = await withConcept();
    const file = h.cad.register('DXF-1', drawing([block({ handle: 'U1', blockName: 'XYZ_LA' })]));
    const detail = await h.uploads.uploadLayout(h.project.id, h.asLead, layout(), { files: [uploaded(file, 'a.dxf')] });
    expect(detail.elements).toHaveLength(1);
    expect(detail.elements[0]).toMatchObject({ blockName: 'XYZ_LA', categoryId: null });
    expect(detail.version.sceneJson!.floors[0].scene.warnings).toContain(
      'Block XYZ_LA chưa gán được danh mục sản phẩm.',
    );
  });

  it('UT_UploadDxfVersion UTCID08 - dự án PRODUCT_SELECTION → BusinessRuleError LAYOUT_LOCKED_IN_PRODUCTS, không tạo version, không lưu file', async () => {
    const h = await createDesignsHarness({ projectStatus: 'PRODUCT_SELECTION' });
    h.addVersion({ versionType: 'LAYOUT_2D', status: 'APPROVED' });
    h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT' });
    const file = h.cad.register('DXF-1', drawing([block()]));
    const error = await caught(
      h.uploads.uploadLayout(h.project.id, h.asLead, layout({ revisionType: 'MINOR' }), { files: [uploaded(file, 'a.dxf')] }),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('LAYOUT_LOCKED_IN_PRODUCTS');
    expect(h.stageOf('RENDER_3D')).toHaveLength(1);
    expect(h.stageOf('LAYOUT_2D')).toHaveLength(1);
    expect(h.storage.keys().filter((k) => k.startsWith('projects/'))).toHaveLength(0);
  });

  describe('tầng mới trùng level với tầng có sẵn của căn', () => {
    /** Căn 2 tầng (tầng 2 tạo từ khảo sát), bản trước chỉ vẽ tầng 1. */
    async function onlyFloor1Drawn() {
      const h = await withConcept(2);
      const [f1] = h.floors;
      const v1 = h.addVersion({
        versionType: 'LAYOUT_2D',
        sceneJson: { floors: [{ floorId: f1.id, scene: drawing([]).scene }] },
      });
      return { h, v1 };
    }

    it('UT_UploadDxfVersion UTCID14 - FE gửi tầng 2 dạng tầng mới (level + name), bản trước chưa vẽ tầng 2 → dùng tầng có sẵn, không tạo tầng', async () => {
      const { h } = await onlyFloor1Drawn();
      const file = h.cad.register('F2', drawing([block({ handle: 'N1' })]));
      const detail = await h.uploads.uploadLayout(
        h.project.id,
        h.asLead,
        layout({ title: 'Thêm tầng 2', revisionType: 'MINOR', floors: [{ level: 2, name: 'Tầng 2' }] }),
        { files: [uploaded(file, 'tang2.dxf')] },
      );
      expect(h.apartments.createFloors).toHaveBeenCalledWith(expect.any(String), []);
      expect(detail.version.sceneJson!.floors.map((f) => f.floorId)).toEqual([h.floors[0].id, h.floors[1].id]);
      expect(detail.elements.find((e) => e.dxfHandle === 'N1')!.floorId).toBe(h.floors[1].id);
    });

    it('UT_UploadDxfVersion UTCID15 - tầng mới trùng level với tầng đã có bản vẽ ở bản trước → ConflictError FLOOR_LEVEL_EXISTS', async () => {
      const { h } = await onlyFloor1Drawn();
      const file = h.cad.register('F1', drawing([block()]));
      const error = await caught(
        h.uploads.uploadLayout(
          h.project.id,
          h.asLead,
          layout({ revisionType: 'MINOR', floors: [{ level: 1, name: 'Tầng 1' }] }),
          { files: [uploaded(file, 'tang1.dxf')] },
        ),
      );
      expect(error).toBeInstanceOf(ConflictError);
      expect(error.code).toBe('FLOOR_LEVEL_EXISTS');
      expect(h.stageOf('LAYOUT_2D')).toHaveLength(1);
    });

    it('UT_UploadDxfVersion UTCID16 - gửi cả floorId tầng 2 lẫn tầng mới level 2 → BusinessRuleError DUPLICATE_FLOOR', async () => {
      const { h } = await onlyFloor1Drawn();
      const a = h.cad.register('A', drawing([block()]));
      const b = h.cad.register('B', drawing([block()]));
      const error = await caught(
        h.uploads.uploadLayout(
          h.project.id,
          h.asLead,
          layout({ revisionType: 'MINOR', floors: [{ floorId: h.floors[1].id }, { level: 2, name: 'Tầng 2' }] }),
          { files: [uploaded(a, 'a.dxf'), uploaded(b, 'b.dxf')] },
        ),
      );
      expect(error.code).toBe('DUPLICATE_FLOOR');
    });
  });

  describe('tường / cửa theo khảo sát (STRUCTURE_CHANGED)', () => {
    /** Bản vẽ có tường (đường tim) + 1 cửa D1; `shift` dời cả tường lẫn cửa theo trục y (mét). */
    const structured = (blocks: CadBlock[], shift = 0, door: Partial<CadOpening> = {}) => {
      const d = drawing(blocks);
      d.scene.wallSegments = [[[0, 1.0004999 + shift], [5, 1.0004999 + shift]]];
      d.scene.openings = [
        { handle: 'D1', blockName: 'DOOR-01', type: 'DOOR', x: 2.0004999, y: shift, rotation: 0, width: 0.9, wallKind: null, wallIndex: null, ...door },
      ];
      return d;
    };

    async function withPrevious() {
      const h = await withConcept();
      const v1 = h.addVersion({ versionType: 'LAYOUT_2D' });
      h.addElement(v1, { dxfHandle: 'A1' });
      h.cad.register('BASE-STRUCT', structured([block({ handle: 'A1' })]));
      h.addDrawingAsset(v1, h.floors[0], 'BASE-STRUCT');
      const upload = (content: string, d: ReturnType<typeof structured>) =>
        h.uploads.uploadLayout(h.project.id, h.asLead, layout({ title: 'v2', revisionType: 'MINOR' }), {
          files: [uploaded(h.cad.register(content, d), 'v2.dxf')],
        });
      return { h, v1, upload };
    }

    it('UT_UploadDxfVersion UTCID09 - bản 2D thứ hai chỉ dời / thêm đồ → tạo version', async () => {
      const { h, upload } = await withPrevious();
      const detail = await upload('MOVED', structured([block({ handle: 'A1', x: 3, y: 3 }), block({ handle: 'B2', x: 4, y: 1 })]));
      expect(detail.version.versionNo).toBe(2);
      expect(h.stageOf('LAYOUT_2D')).toHaveLength(2);
    });

    it('UT_UploadDxfVersion UTCID10 - file lưu lại, không đổi gì (tọa độ lệch < 1 mm, qua ngưỡng làm tròn mm) → upload được', async () => {
      const { upload } = await withPrevious();
      // 1.0004999 → 1.0005001: làm tròn mm cho 1000 và 1001, nhưng chỉ lệch 0.0002 mm.
      const detail = await upload('RESAVED', structured([block({ handle: 'A1' })], 0.0000002, { x: 2.0005001 }));
      expect(detail.version.versionNo).toBe(2);
    });

    it('UT_UploadDxfVersion UTCID11 - dời tường → BusinessRuleError STRUCTURE_CHANGED (wallsChanged), không lưu file', async () => {
      const { h, upload } = await withPrevious();
      const keysBefore = h.storage.keys().length;
      const error = await caught(upload('WALL', structured([block({ handle: 'A1' })], 0.2, { y: 0 })));
      expect(error).toBeInstanceOf(BusinessRuleError);
      expect(error.code).toBe('STRUCTURE_CHANGED');
      expect(error.details).toMatchObject({ floorId: h.floors[0].id, wallsChanged: true, changedHandles: [] });
      expect(h.stageOf('LAYOUT_2D')).toHaveLength(1);
      // Kiểm trước khi lưu file: storage không có file mới.
      expect(h.storage.keys()).toHaveLength(keysBefore);
    });

    it('UT_UploadDxfVersion UTCID12 - dời / thêm cửa → STRUCTURE_CHANGED kèm changedHandles', async () => {
      const { upload } = await withPrevious();
      const d = structured([block({ handle: 'A1' })], 0, { x: 3 });
      d.scene.openings.push({ handle: 'W9', blockName: 'WIN-01', type: 'WINDOW', x: 4, y: 1, rotation: 0, width: 1.2, wallKind: null, wallIndex: null });
      const error = await caught(upload('DOOR', d));
      expect(error.code).toBe('STRUCTURE_CHANGED');
      expect(error.details).toMatchObject({ wallsChanged: false });
      expect(new Set((error.details as { changedHandles: string[] }).changedHandles)).toEqual(new Set(['D1', 'W9']));
    });

    it('UT_UploadDxfVersion UTCID13 - bản 2D đầu tiên không kiểm tường / cửa', async () => {
      const h = await withConcept();
      const file = h.cad.register('FIRST', structured([block()], 0.5));
      const detail = await h.uploads.uploadLayout(h.project.id, h.asLead, layout(), { files: [uploaded(file, 'a.dxf')] });
      expect(detail.version.versionNo).toBe(1);
    });
  });
});

describe('DesignVersion.structureChanges', () => {
  const scene = (overrides: Partial<CadScene> = {}): CadScene => ({ ...drawing([]).scene, ...overrides });
  const square = (x0: number): PlanPoint[] => [[x0, 0], [x0 + 5, 0], [x0 + 5, 5], [x0, 5]];

  it('tường vòng kín bắt đầu ở điểm khác / đi ngược chiều, lệch < 1 mm → không đổi', () => {
    const a = scene({ walls: [{ outer: square(0), holes: [] }] });
    const reversed = [...square(0.0009)].reverse();
    const b = scene({ walls: [{ outer: [...reversed.slice(1), reversed[0]], holes: [] }] });
    expect(DesignVersion.structureChanges(a, b)).toEqual({ wallsChanged: false, changedOpenings: [] });
  });

  it('tường lệch > 1 mm → đổi', () => {
    const a = scene({ walls: [{ outer: square(0), holes: [] }] });
    const b = scene({ walls: [{ outer: square(0.002), holes: [] }] });
    expect(DesignVersion.structureChanges(a, b).wallsChanged).toBe(true);
  });

  it('đường tim đảo hai đầu, thứ tự khác → không đổi; thêm một đoạn → đổi', () => {
    const seg = (y: number): [PlanPoint, PlanPoint] => [[0, y], [5, y]];
    const a = scene({ wallSegments: [seg(1), seg(2)] });
    const b = scene({ wallSegments: [[[5, 2], [0, 2]], seg(1.0005)] });
    expect(DesignVersion.structureChanges(a, b).wallsChanged).toBe(false);
    expect(DesignVersion.structureChanges(a, scene({ wallSegments: [seg(1), seg(2), seg(3)] })).wallsChanged).toBe(true);
  });

  it('cửa xoay gần 2π, cửa không handle ghép theo vị trí', () => {
    const door = (o: Partial<CadOpening>): CadOpening => ({
      handle: null, blockName: 'DOOR-01', type: 'DOOR', x: 1, y: 0, rotation: 0, width: 0.9, wallKind: null, wallIndex: null, ...o,
    });
    const a = scene({ openings: [door({ handle: 'D1', rotation: 0 }), door({ x: 3 })] });
    const b = scene({ openings: [door({ x: 3.0004 }), door({ handle: 'D1', rotation: 2 * Math.PI - 0.0005 })] });
    expect(DesignVersion.structureChanges(a, b).changedOpenings).toEqual([]);
    const c = scene({ openings: [door({ handle: 'D1' }), door({ x: 3.5 })] });
    expect(DesignVersion.structureChanges(a, c).changedOpenings).toEqual([
      { handle: null, blockName: 'DOOR-01' },
      { handle: null, blockName: 'DOOR-01' },
    ]);
  });
});
