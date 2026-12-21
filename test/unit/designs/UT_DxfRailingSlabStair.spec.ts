import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CadDrawing, CadScene, PlanPoint } from '../../../src/common/ports/cad-files.js';
import { DesignVersion } from '../../../src/modules/designs/entities/design-version.entity.js';
import { DxfCadFiles } from '../../../src/infrastructure/dxf-cad-files.js';

const cad = new DxfCadFiles();
const fixturePath = (name: string) => new URL(`../../fixtures/${name}`, import.meta.url);
const read = (data: Buffer | string): CadDrawing =>
  cad.readDxf(Buffer.isBuffer(data) ? data : Buffer.from(data), { wallHeight: 3 })!;
const fixture = (name: string) => read(readFileSync(fixturePath(name)));

/** Kết quả parser trước khi nhận RAILING / SLAB / STAIR (file không có lan can, sàn). */
const BASELINE = JSON.parse(readFileSync(fixturePath('cad/rooms-baseline.json'), 'utf8')) as Record<
  string,
  Pick<CadScene, 'rooms' | 'walls' | 'wallSegments' | 'openings'> & {
    sceneKeys: string[];
    blocks: [string | null, number | null][];
  }
>;

// ---------- DXF tối thiểu (mét) ----------
const poly = (layer: string, pts: PlanPoint[], closed: boolean) =>
  [
    '0', 'LWPOLYLINE', '8', layer, '90', String(pts.length), '70', closed ? '1' : '0',
    ...pts.flatMap(([x, y]) => ['10', String(x), '20', String(y)]),
  ].join('\n');
const text = (value: string, [x, y]: PlanPoint) =>
  ['0', 'TEXT', '8', 'TEXT', '10', String(x), '20', String(y), '40', '0.2', '1', value].join('\n');
const dxf = (...entities: string[]) =>
  [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES', ...entities, '0', 'ENDSEC', '0', 'EOF', '',
  ].join('\n');
const rect = (x1: number, y1: number, x2: number, y2: number): PlanPoint[] => [
  [x1, y1], [x2, y1], [x2, y2], [x1, y2],
];
/** Nhà 6 × 5 m (tường bao 0.2 m, một phòng), ban công 4 × 1.5 m phía dưới, lan can 3 cạnh. */
const HOUSE = [poly('WALL', rect(0, 0, 6, 5), true), poly('WALL', rect(0.2, 0.2, 5.8, 4.8), true)];
const BALCONY_RAILING = poly('RAILING', [[0, 0], [0, -1.5], [4, -1.5], [4, 0]], false);

describe('UT_DxfRailingSlabStair', () => {
  it('UT_DxfRailingSlabStair UTCID01 - can-ho-ban-cong (apartment.dxf): có phòng Balcony, đồ ở ban công có roomIndex, scene có railings + slabs', () => {
    const { scene, blocks } = fixture('e2e/apartment.dxf');

    const balcony = scene.rooms.findIndex((r) => r.name === 'Balcony');
    expect(balcony).toBeGreaterThanOrEqual(0);
    expect(scene.rooms[balcony].hasName).toBe(true);
    const onBalcony = blocks.filter((b) => b.y < 0);
    expect(onBalcony.map((b) => b.blockName.replace(/-\d+$/, '')).sort()).toEqual(
      ['ARMCHAIR', 'ARMCHAIR', 'PLANT', 'PLANT'],
    );
    for (const b of onBalcony) expect(b.roomIndex).toBe(balcony);
    expect(blocks.every((b) => b.roomIndex !== null)).toBe(true);
    expect(scene.railings?.length).toBeGreaterThanOrEqual(1);
    expect(scene.railings?.[0]).toMatchObject({ closed: false });
    expect(scene.railingHeight).toBe(1.1);
    expect(scene.slabs).toHaveLength(1);
    expect(scene.stairs).toBeUndefined();
  });

  it('UT_DxfRailingSlabStair UTCID02 - nha-pho-tang-2: ban công + lan can cầu thang + sàn + cầu thang; đồ ban công có phòng, sảnh cầu thang không thành ban công', () => {
    const { scene, blocks } = fixture('cad/nha-pho-tang-2.dxf');
    expect(scene.rooms.map((r) => r.name)).toEqual([
      'Balcony', 'Master bedroom', 'Stair lobby', 'Study', 'Bedroom 2', 'Bathroom',
    ]);
    expect(blocks.every((b) => b.roomIndex !== null)).toBe(true);
    expect(blocks.filter((b) => b.y < 0).every((b) => b.roomIndex === 0)).toBe(true);
    expect(scene.railings).toHaveLength(3);
    expect(scene.slabs).toHaveLength(1);
    expect(scene.stairs?.length).toBeGreaterThan(0);
  });

  it('UT_DxfRailingSlabStair UTCID03 - vùng lan can bao, không có chữ → "Ban công"; có sàn phủ → vẫn là phòng; sàn không phủ hết → bên ngoài', () => {
    const noText = read(dxf(...HOUSE, BALCONY_RAILING));
    expect(noText.scene.rooms.map((r) => [r.name, r.hasName])).toEqual([
      ['Ban công', true],
      ['Phòng', false],
    ]);
    expect(noText.scene.slabs).toBeUndefined();

    const fullSlab = read(dxf(...HOUSE, BALCONY_RAILING, poly('SLAB', rect(0, -1.5, 4, 0), true)));
    expect(fullSlab.scene.rooms.map((r) => r.name)).toEqual(['Ban công', 'Phòng']);
    expect(fullSlab.scene.slabs).toHaveLength(1);

    const halfSlab = read(dxf(...HOUSE, BALCONY_RAILING, poly('SAN NEN', rect(0, -1.5, 2, 0), true)));
    expect(halfSlab.scene.rooms.map((r) => r.name)).toEqual(['Phòng']);

    const labelled = read(dxf(...HOUSE, BALCONY_RAILING, text('Logia', [2, -0.7])));
    expect(labelled.scene.rooms[0].name).toBe('Logia');
  });

  it('UT_DxfRailingSlabStair UTCID04 - lan can cầu thang trong phòng không tạo ban công; cầu thang không chắn; "SANITARY" không phải sàn', () => {
    const { scene } = read(
      dxf(
        ...HOUSE,
        text('Living room', [3, 3]),
        poly('RAILING', [[1.5, 0.2], [1.5, 3]], false),
        poly('STAIR', rect(0.3, 0.3, 1.4, 3), true),
        poly('STAIR', rect(0.5, 0.5, 1.2, 2.8), true),
        poly('SANITARY', rect(4, 1, 5, 2), true),
      ),
    );
    expect(scene.rooms.map((r) => r.name)).toEqual(['Living room']);
    // chỉ viền ngoài của cầu thang
    expect(scene.stairs).toEqual([rect(0.3, 0.3, 1.4, 3)]);
    expect(scene.slabs).toBeUndefined();
  });

  it('UT_DxfRailingSlabStair UTCID05 - sàn hạ cốt (thềm thay giày): đọc viền và độ hạ, không thành tường / phòng / sàn; "NHA COT" không phải sàn hạ cốt', () => {
    const step = rect(0.2, 3.8, 1.4, 4.8);
    const plain = read(dxf(...HOUSE));
    for (const [layer, depth] of [
      ['SUNKEN', 0.12],
      ['GENKAN-150', 0.15],
      ['THEM', 0.12],
      ['SAN HA COT 100MM', 0.1],
      ['SLAB-SUNKEN-9', 0.12],
    ] as const) {
      const { scene } = read(dxf(...HOUSE, poly(layer, step, true)));
      expect(scene.sunken).toEqual([{ outline: step, depth }]);
      expect(scene.rooms).toEqual(plain.scene.rooms);
      expect(scene.walls).toEqual(plain.scene.walls);
      expect(scene.slabs).toBeUndefined();
    }
    expect(plain.scene.sunken).toBeUndefined();
    expect(read(dxf(...HOUSE, poly('NHA COT', step, true))).scene.sunken).toBeUndefined();
  });

  it.each(Object.keys(BASELINE))(
    'UT_DxfRailingSlabStair UTCID05 - hồi quy, file không có lan can / sàn (%s): phòng, tường, cửa, roomIndex y như trước; chỉ thêm stairs khi có layer STAIR',
    (name) => {
      const before = BASELINE[name];
      const { scene, blocks } = fixture(name);
      const hasStair = /STAIR/.test(readFileSync(fixturePath(name), 'utf8'));

      expect(scene.rooms).toEqual(before.rooms);
      expect(scene.walls).toEqual(before.walls);
      expect(scene.wallSegments).toEqual(before.wallSegments);
      expect(scene.openings).toEqual(before.openings);
      expect(blocks.map((b) => [b.handle, b.roomIndex])).toEqual(before.blocks);
      expect(Object.keys(scene).sort()).toEqual(
        [...before.sceneKeys, ...(hasStair ? ['stairs'] : [])].sort(),
      );
      expect(scene.railings).toBeUndefined();
      expect(scene.slabs).toBeUndefined();
      if (hasStair) expect(scene.stairs?.length).toBeGreaterThan(0);
    },
  );

  it('UT_DxfRailingSlabStair UTCID06 - so cấu trúc: đổi / thêm / bớt lan can → wallsChanged; cùng lan can (đi ngược chiều) → không đổi; sàn, cầu thang không so', () => {
    const base = fixture('e2e/apartment.dxf').scene;
    const withRailings = (railings: CadScene['railings']): CadScene => ({ ...base, railings });
    const rails = base.railings!;
    const moved = rails.map((r, i) =>
      i === 0 ? { ...r, points: r.points.map(([x, y], j): PlanPoint => (j === 1 ? [x + 0.1, y] : [x, y])) } : r,
    );
    const reversed = rails.map((r) => ({ ...r, points: [...r.points].reverse() }));

    expect(DesignVersion.structureChanges(base, withRailings(reversed)).wallsChanged).toBe(false);
    expect(DesignVersion.structureChanges(base, withRailings(moved)).wallsChanged).toBe(true);
    expect(DesignVersion.structureChanges(base, withRailings(undefined)).wallsChanged).toBe(true);
    expect(
      DesignVersion.structureChanges(base, { ...base, slabs: [], stairs: [rect(0, 0, 1, 1)] }).wallsChanged,
    ).toBe(false);
    // bản cũ không có railings, bản mới cũng không: không đổi
    const { railings: _r, ...old } = base;
    expect(DesignVersion.structureChanges(old as CadScene, old as CadScene).wallsChanged).toBe(false);
  });
});
