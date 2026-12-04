import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ForbiddenError,
  RequestValidationError,
} from '../../../src/common/errors/index.js';
import type { UploadLayoutInput } from '../../../src/modules/designs/design-uploads.service.js';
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
});
