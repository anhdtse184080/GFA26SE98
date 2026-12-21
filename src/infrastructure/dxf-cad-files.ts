import dxfParserModule from 'dxf-parser';
import type {
  AppliedLayout,
  CadBlock,
  CadDrawing,
  CadFiles,
  CadLayoutChange,
  CadLayerKind,
  CadOpening,
  CadRailing,
  CadRoom,
  CadSunkenFloor,
  CadWall,
  PlanPoint,
} from '../common/ports/cad-files.js';

// Gói CommonJS: khi import từ ESM, giá trị mặc định là chính class; file .d.ts lại khai báo kiểu ESM (`default`).
const DxfParser =
  dxfParserModule as unknown as typeof dxfParserModule.DxfParser;

/**
 * Đọc DXF dạng text bằng `dxf-parser` (logic theo demo 2D-3D: `dxfToScene.js`, `rooms.js`).
 * Layer nhận theo tên, file từ nhiều nguồn dùng được không cần sửa:
 * - tường (WALL, A-WALL, TUONG…): polyline kín là viền tường (vòng nằm trong vòng khác là lỗ), polyline hở / LINE là đường tim
 * - nội thất (FURNITURE, NOI THAT…), đèn (LIGHTING, DEN…), đồ treo tường (WALL-ITEM, DO TREO…): block INSERT
 * - cửa (DOOR, CUA), cửa sổ (WINDOW, CUASO): block INSERT, gắn vào tường gần nhất
 * - lan can (RAILING, LAN CAN, PARAPET…): polyline / LINE, chắn như tường mỏng khi tìm phòng (ban công thành phòng)
 * - sàn hạ cốt (SUNKEN, GENKAN, THEM, HA COT…): polyline kín, ví dụ thềm thay giày; số cuối tên layer là độ hạ (mm)
 * - sàn (SLAB, SAN NEN…), cầu thang (STAIR, CAU THANG…): polyline kín, chỉ để hiển thị (sàn giới hạn vùng ban công)
 * Ghi: `applyLayoutChanges` sửa trực tiếp văn bản DXF theo handle (dxf-parser không có writer).
 * Chưa làm: snap đồ treo tường vào mặt tường, nhận version gốc của file.
 */
export class DxfCadFiles implements CadFiles {
  readDxf(data: Buffer, options: { wallHeight: number }): CadDrawing | null {
    const text = data.toString('utf8');
    // DXF nhị phân bắt đầu bằng "AutoCAD Binary DXF"; file text luôn có SECTION + ENTITIES
    if (
      text.startsWith('AutoCAD Binary DXF') ||
      !/^\s*SECTION\s*$/m.test(text) ||
      !/^\s*ENTITIES\s*$/m.test(text)
    ) {
      return null;
    }
    let dxf: ParsedDxf | null;
    try {
      dxf = new DxfParser().parseSync(text) as unknown as ParsedDxf | null;
    } catch {
      return null;
    }
    if (!dxf || !Array.isArray(dxf.entities)) return null;
    return toDrawing(dxf, options.wallHeight);
  }

  applyLayoutChanges(
    base: Buffer,
    changes: readonly CadLayoutChange[],
  ): AppliedLayout | null {
    return applyChanges(base, changes);
  }
}

// ---------- Kiểu tối thiểu của kết quả dxf-parser (thư viện khai báo kiểu rời rạc theo từng entity) ----------

interface DxfPoint {
  x: number;
  y: number;
}

interface DxfEntity {
  type: string;
  layer?: string;
  handle?: string | number;
  name?: string;
  position?: DxfPoint;
  /** TEXT: điểm chèn (MTEXT dùng `position`). */
  startPoint?: DxfPoint;
  /** TEXT, MTEXT */
  text?: string;
  rotation?: number;
  xScale?: number;
  yScale?: number;
  vertices?: DxfPoint[];
  center?: DxfPoint;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  shape?: boolean;
  closed?: boolean;
}

interface DxfBlock {
  entities?: DxfEntity[];
  position?: DxfPoint;
}

interface ParsedDxf {
  header?: Record<string, unknown>;
  entities: DxfEntity[];
  blocks?: Record<string, DxfBlock>;
}

interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// ---------- Nhận layer ----------

/** `$INSUNITS` → mét trên một đơn vị bản vẽ. */
const UNIT_TO_M: Readonly<Record<number, number>> = {
  1: 0.0254,
  2: 0.3048,
  4: 0.001,
  5: 0.01,
  6: 1,
};
const DEFAULT_WALL_THICKNESS = 0.2;

const WALL_ITEM_RE = /WALL.?ITEM|WALL.?MOUNT|WALL.?HUNG|DO.?TREO|ĐỒ.?TREO/i;
const LIGHT_RE = /LIGHT|LAMP|LTG|^DEN|ĐÈN/i;
// thử sau WALL_ITEM_RE vì "WALL-ITEM" cũng chứa WALL
const WALL_RE = /WALL|TUONG|TƯỜNG|MUR/i;
const FURNITURE_RE = /FURN|NOI.?THAT|NỘI.?THẤT|FF.?E|EQUIP|DECOR|INTERIOR/i;
// "CUASO" (cửa sổ) cũng chứa "CUA" (cửa) nên thử cửa sổ trước
const WINDOW_RE = /WINDOW|WIN|CUASO|CỬA.?SỔ/i;
const DOOR_RE = /DOOR|CUA|CỬA/i;
// Lan can / sàn / cầu thang: thử trước tường và NOT_FURNITURE_RE ("SAN" đứng riêng, tránh khớp nhầm "SANITARY").
const RAILING_RE = /RAIL|LAN.?CAN|BALUSTR|PARAPET/i;
const SLAB_RE = /^SLAB|^SAN$|SAN.?NEN|FLOOR.?PLATE/i;
const STAIR_RE = /STAIR|CAU.?THANG/i;
// Sàn hạ cốt: thử trước mọi nhóm khác. "HA COT" phải đứng đầu từ, tránh khớp nhầm "NHA COT".
const SUNKEN_RE =
  /SUNKEN|GENKAN|(^|[^A-Z])H[AẠ].?(COT|CỐT|NEN|NỀN)|(^|[^A-Z])TH[EỀ]M($|[^A-Z])/i;
/** Độ hạ cốt khi tên layer không ghi số, mét. */
const SUNKEN_DEPTH = 0.12;
const NOT_FURNITURE_RE =
  /DOOR|WIN|CUA|CỬA|DIM|TEXT|ANNO|TITLE|GRID|AXIS|HATCH|WALL|TUONG|TƯỜNG|LIGHT|LAMP|LTG|ĐÈN|RAIL|LAN.?CAN|BALUSTR|PARAPET|^SLAB|^SAN$|SAN.?NEN|FLOOR.?PLATE|STAIR|CAU.?THANG/i;
/** Mét. */
const RAILING_HEIGHT = 1.1;
/** Bề dày lan can khi tìm phòng, mét (mỏng hơn tường). */
const RAILING_THICKNESS = 0.05;

/** Độ hạ cốt ghi ở cuối tên layer, milimét (`SUNKEN-150`); không ghi hoặc ngoài 30–450 mm thì lấy mặc định. */
function sunkenDepth(layer: string): number {
  const mm = Number(/(\d{2,3})\s*(MM)?$/i.exec(layer)?.[1]);
  return mm >= 30 && mm <= 450 ? mm / 1000 : SUNKEN_DEPTH;
}

function toDrawing(dxf: ParsedDxf, wallHeight: number): CadDrawing {
  const unitCode = dxf.header?.$INSUNITS;
  const k = (typeof unitCode === 'number' && UNIT_TO_M[unitCode]) || 0.001;
  const t = DEFAULT_WALL_THICKNESS;
  const warnings: string[] = [];
  if (!unitCode) warnings.push('File không có $INSUNITS, coi đơn vị là mm.');

  const entities = dxf.entities;
  const layerOf = (e: DxfEntity) => (e.layer ?? '').toUpperCase();
  const layerNames = [...new Set(entities.map(layerOf))];
  // sàn hạ cốt tách ra trước: tên layer có thể chứa cả SLAB / SAN / WALL
  const sunkenLayers = layerNames.filter((n) => SUNKEN_RE.test(n));
  const allLayers = layerNames.filter((n) => !SUNKEN_RE.test(n));

  // ----- Lan can, sàn, cầu thang (không là tường / đồ) -----
  const railingLayers = allLayers.filter((n) => RAILING_RE.test(n));
  const slabLayers = allLayers.filter(
    (n) => !RAILING_RE.test(n) && SLAB_RE.test(n),
  );
  const stairLayers = allLayers.filter(
    (n) => !RAILING_RE.test(n) && !SLAB_RE.test(n) && STAIR_RE.test(n),
  );
  const onLayers = (layers: readonly string[]) =>
    entities.filter((x) => x.vertices && layers.includes(layerOf(x)));
  const scaled = (e: DxfEntity) =>
    entityPoints(e).map(([x, y]): PlanPoint => [x * k, y * k]);
  const isClosed = (e: DxfEntity, pts: readonly PlanPoint[]) =>
    (e.shape === true || e.closed === true) && pts.length >= 3;
  const railings: CadRailing[] = onLayers(railingLayers).flatMap((e) => {
    const points = scaled(e);
    return points.length >= 2 ? [{ points, closed: isClosed(e, points) }] : [];
  });
  const closedLoops = (layers: readonly string[]) =>
    onLayers(layers).flatMap((e) => {
      const pts = scaled(e);
      return isClosed(e, pts) ? [pts] : [];
    });
  const slabs = closedLoops(slabLayers);
  // chỉ viền ngoài: bỏ vòng nằm trong vòng khác (bậc, chiếu nghỉ vẽ kín bên trong)
  const stairs = outermostLoops(closedLoops(stairLayers));
  const sunken: CadSunkenFloor[] = sunkenLayers.flatMap((layer) =>
    outermostLoops(closedLoops([layer])).map((outline) => ({
      outline,
      depth: sunkenDepth(layer),
    })),
  );

  // ----- Tường -----
  const structural = new Set([...railingLayers, ...slabLayers, ...stairLayers]);
  const wallLayers = allLayers.filter(
    (n) => WALL_RE.test(n) && !WALL_ITEM_RE.test(n) && !structural.has(n),
  );
  if (!wallLayers.length) warnings.push('Không nhận ra layer tường.');
  const loops: PlanPoint[][] = [];
  const segments: [PlanPoint, PlanPoint][] = [];
  for (const e of entities.filter((x) => wallLayers.includes(layerOf(x)))) {
    const pts = entityPoints(e).map(([x, y]): PlanPoint => [x * k, y * k]);
    if (pts.length < 2) continue;
    if ((e.shape === true || e.closed === true) && pts.length >= 3) {
      loops.push(pts);
    } else {
      for (let i = 0; i < pts.length - 1; i++) {
        segments.push([pts[i], pts[i + 1]]);
      }
    }
  }
  const walls = nestLoops(loops);
  if (!loops.length && !segments.length) {
    warnings.push('Không tìm thấy tường.');
  }

  // ----- Block -----
  const inserts = entities.filter(
    (e) => e.type === 'INSERT' && e.name && !e.name.startsWith('*'),
  );
  const insertLayers = [...new Set(inserts.map(layerOf))].filter(
    (n) => !SUNKEN_RE.test(n),
  );
  const doorSet = insertLayers.filter(
    (n) => !WINDOW_RE.test(n) && DOOR_RE.test(n),
  );
  const windowSet = insertLayers.filter((n) => WINDOW_RE.test(n));
  const wallItemSet = insertLayers.filter((n) => WALL_ITEM_RE.test(n));
  const lightSet = insertLayers.filter(
    (n) => LIGHT_RE.test(n) && !WALL_ITEM_RE.test(n),
  );
  const special = new Set([
    ...doorSet,
    ...windowSet,
    ...wallItemSet,
    ...lightSet,
  ]);
  const furnitureSet = (
    insertLayers.some((n) => FURNITURE_RE.test(n))
      ? insertLayers.filter((n) => FURNITURE_RE.test(n))
      : insertLayers.filter((n) => !NOT_FURNITURE_RE.test(n))
  ).filter((n) => !special.has(n));

  const kindOf = (layer: string): CadLayerKind | null => {
    if (furnitureSet.includes(layer)) return 'FURNITURE';
    if (lightSet.includes(layer)) return 'LIGHTING';
    if (wallItemSet.includes(layer)) return 'WALL_ITEM';
    return null;
  };
  const handleOf = (e: DxfEntity) =>
    e.handle !== undefined && e.handle !== ''
      ? String(e.handle).toUpperCase()
      : null;

  const blocks: CadBlock[] = [];
  for (const e of inserts) {
    const layerKind = kindOf(layerOf(e));
    if (!layerKind) continue;
    const name = e.name as string;
    const b = boundsOfBlock(dxf.blocks?.[name]);
    if (!b) {
      warnings.push(`Block ${name} không có hình, bỏ qua.`);
      continue;
    }
    const sx = e.xScale ?? 1;
    const sy = e.yScale ?? 1;
    const rot = ((e.rotation ?? 0) * Math.PI) / 180;
    const cx = ((b.minX + b.maxX) / 2) * sx;
    const cy = ((b.minY + b.maxY) / 2) * sy;
    const px = e.position?.x ?? 0;
    const py = e.position?.y ?? 0;
    blocks.push({
      handle: handleOf(e),
      blockName: name,
      layer: e.layer ?? '',
      layerKind,
      x: (px + cx * Math.cos(rot) - cy * Math.sin(rot)) * k,
      y: (py + cx * Math.sin(rot) + cy * Math.cos(rot)) * k,
      rotationDeg: e.rotation ?? 0,
      widthMm: Math.round(Math.abs((b.maxX - b.minX) * sx) * k * 1000),
      depthMm: Math.round(Math.abs((b.maxY - b.minY) * sy) * k * 1000),
      roomIndex: null,
      insert: { x: px, y: py },
      xScale: sx,
      yScale: sy,
    });
  }
  if (blocks.some((b) => b.handle === null)) {
    warnings.push(
      'Có block không có handle: không nhận lại được món đó qua các version.',
    );
  }
  if (!blocks.some((b) => b.layerKind === 'FURNITURE')) {
    warnings.push('Không tìm thấy block nội thất (đồ phải vẽ bằng block).');
  }

  // ----- Cửa, cửa sổ: trục X của block chạy dọc tường, bề rộng = độ dài X của block × |scale| -----
  const openings: CadOpening[] = [];
  for (const [type, set] of [
    ['DOOR', doorSet],
    ['WINDOW', windowSet],
  ] as const) {
    for (const e of inserts.filter((x) => set.includes(layerOf(x)))) {
      const name = e.name as string;
      const b = boundsOfBlock(dxf.blocks?.[name]);
      if (!b) {
        warnings.push(`Block ${name} không có hình, bỏ qua.`);
        continue;
      }
      const sx = e.xScale ?? 1;
      const ang = ((e.rotation ?? 0) * Math.PI) / 180 + (sx < 0 ? Math.PI : 0);
      const width = Math.abs((b.maxX - b.minX) * sx) * k;
      const start: PlanPoint = [
        (e.position?.x ?? 0) * k,
        (e.position?.y ?? 0) * k,
      ];
      const mid: PlanPoint = [
        start[0] + (Math.cos(ang) * width) / 2,
        start[1] + (Math.sin(ang) * width) / 2,
      ];
      const host = hostWallOf(mid, walls, segments, t);
      const onWall = host !== null;
      const handle = handleOf(e);
      if (!onWall) {
        warnings.push(
          `${type === 'DOOR' ? 'Cửa' : 'Cửa sổ'} ${name} (handle ${handle ?? '?'}) không nằm trên tường.`,
        );
      }
      openings.push({
        handle,
        blockName: name,
        type,
        x: start[0],
        y: start[1],
        rotation: ang,
        width,
        wallKind: host?.kind ?? null,
        wallIndex: host?.index ?? null,
      });
    }
  }

  // ----- Chữ tên phòng (layer TEXT) -----
  const labels = entities.flatMap((e): RoomLabel[] => {
    if ((e.type !== 'TEXT' && e.type !== 'MTEXT') || !/TEXT/.test(layerOf(e))) {
      return [];
    }
    const at = e.startPoint ?? e.position;
    const name = roomLabelOf(e.text);
    return at && name ? [{ name, at: [at.x * k, at.y * k] }] : [];
  });

  const rooms = detectRooms(walls, segments, openings, t, blocks, labels, {
    railings,
    slabs,
  });
  return {
    scene: {
      unitScale: k,
      wallHeight,
      wallThickness: t,
      walls,
      wallSegments: segments,
      openings,
      rooms,
      // chỉ thêm khi có: file không có các layer này cho scene y như cũ
      ...(railings.length ? { railings, railingHeight: RAILING_HEIGHT } : {}),
      ...(slabs.length ? { slabs } : {}),
      ...(stairs.length ? { stairs } : {}),
      ...(sunken.length ? { sunken } : {}),
      warnings,
    },
    blocks,
    blockNames: Object.keys(dxf.blocks ?? {}),
  };
}

// ---------- Hình học ----------

/**
 * Tường chứa ô cửa (logic `dxfToScene.js` của prototype): tường kín xét trước, đường tim sau,
 * lấy cái gần trung điểm ô cửa nhất (bằng nhau thì giữ cái xét trước); xa hơn bề dày tường → `null`.
 */
function hostWallOf(
  mid: PlanPoint,
  walls: readonly CadWall[],
  segments: readonly [PlanPoint, PlanPoint][],
  maxDistance: number,
): { kind: 'wall' | 'segment'; index: number } | null {
  let best: { d: number; kind: 'wall' | 'segment'; index: number } | null =
    null;
  for (let i = 0; i < walls.length; i++) {
    const d = distToWall(mid, walls[i]);
    if (!best || d < best.d) best = { d, kind: 'wall', index: i };
  }
  for (let i = 0; i < segments.length; i++) {
    const d = distToSeg(mid, segments[i]);
    if (!best || d < best.d) best = { d, kind: 'segment', index: i };
  }
  return best && best.d <= maxDistance
    ? { kind: best.kind, index: best.index }
    : null;
}

function entityPoints(e: DxfEntity): PlanPoint[] {
  if (e.vertices) return e.vertices.map((v): PlanPoint => [v.x, v.y]);
  if (!e.center || e.radius === undefined) return [];
  const { x, y } = e.center;
  const r = e.radius;
  if (e.type === 'CIRCLE') {
    return [
      [x - r, y - r],
      [x + r, y + r],
    ];
  }
  if (e.type === 'ARC') {
    // chỉ phần cung được quét: 2 đầu mút + các điểm cực (0, 90, 180, 270°) nằm trong cung.
    // Cung mở cửa không được tính cả vòng tròn, kẻo cửa rộng gấp đôi.
    const TAU = Math.PI * 2;
    const a0 = e.startAngle ?? 0;
    const sweep = ((((e.endAngle ?? 0) - a0) % TAU) + TAU) % TAU || TAU;
    const angles = [a0, a0 + sweep];
    for (let q = 0; q < 4; q++) {
      if (((((q * Math.PI) / 2 - a0) % TAU) + TAU) % TAU <= sweep) {
        angles.push((q * Math.PI) / 2);
      }
    }
    return angles.map((a): PlanPoint => [
      x + r * Math.cos(a),
      y + r * Math.sin(a),
    ]);
  }
  return [];
}

/** Khung bao của hình trong block, tính từ điểm gốc của block. */
function boundsOfBlock(block: DxfBlock | undefined): Bounds | null {
  if (!block) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const e of block.entities ?? []) {
    for (const [x, y] of entityPoints(e)) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  const base = block.position ?? { x: 0, y: 0 };
  return {
    minX: minX - base.x,
    minY: minY - base.y,
    maxX: maxX - base.x,
    maxY: maxY - base.y,
  };
}

/** Điểm trong vòng kín (chẵn-lẻ). */
function inLoop([x, y]: PlanPoint, loop: PlanPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i];
    const [xj, yj] = loop[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function distToSeg(
  [px, py]: PlanPoint,
  [[x1, y1], [x2, y2]]: [PlanPoint, PlanPoint],
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const u = len2
    ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2))
    : 0;
  return Math.hypot(px - x1 - u * dx, py - y1 - u * dy);
}

function distToLoop(p: PlanPoint, loop: PlanPoint[]): number {
  return Math.min(
    ...loop.map((a, i) => distToSeg(p, [a, loop[(i + 1) % loop.length]])),
  );
}

/** 0 khi điểm nằm trên phần tường (trong viền, ngoài các lỗ), ngược lại là khoảng cách tới mép tường gần nhất. */
function distToWall(p: PlanPoint, wall: CadWall): number {
  if (inLoop(p, wall.outer) && !wall.holes.some((h) => inLoop(p, h))) return 0;
  return Math.min(
    distToLoop(p, wall.outer),
    ...wall.holes.map((h) => distToLoop(p, h)),
  );
}

/**
 * Độ sâu lồng nhau quyết định vòng là gì: chẵn = tường đặc, lẻ = lỗ của vòng cha trực tiếp
 * (viền ngoài 0 > lòng phòng 1 > vách trong phòng 2). Tường thật hay chạm/cắt nhau, nên một vòng chỉ "nằm trong"
 * vòng khác khi tâm nằm trong và không đỉnh nào nằm ngoài (nằm trên cạnh vẫn tính).
 */
function nestLoops(loops: PlanPoint[][]): CadWall[] {
  const containers = containersOf(loops);
  const depth = containers.map((c) => c.length);
  const parent = containers.map((c) =>
    c.length ? c.reduce((a, b) => (depth[b] > depth[a] ? b : a)) : -1,
  );
  const walls: CadWall[] = [];
  loops.forEach((loop, i) => {
    if (depth[i] % 2 === 0) {
      walls.push({
        outer: loop,
        holes: loops.filter((_, j) => parent[j] === i && depth[j] % 2 === 1),
      });
    }
  });
  return walls;
}

/** Các vòng không nằm trong vòng nào khác (cùng quy tắc "nằm trong" của `nestLoops`). */
function outermostLoops(loops: PlanPoint[][]): PlanPoint[][] {
  const containers = containersOf(loops);
  return loops.filter((_, i) => !containers[i].length);
}

/** Với mỗi vòng: chỉ số các vòng chứa nó. */
function containersOf(loops: PlanPoint[][]): number[][] {
  const area = (l: PlanPoint[]) =>
    Math.abs(
      l.reduce((s, [x1, y1], i) => {
        const [x2, y2] = l[(i + 1) % l.length];
        return s + x1 * y2 - x2 * y1;
      }, 0),
    ) / 2;
  const centre = (l: PlanPoint[]): PlanPoint => [
    l.reduce((s, p) => s + p[0], 0) / l.length,
    l.reduce((s, p) => s + p[1], 0) / l.length,
  ];
  const onEdge = ([px, py]: PlanPoint, l: PlanPoint[]) =>
    l.some(([x1, y1], i) => {
      const [x2, y2] = l[(i + 1) % l.length];
      const cross = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
      return (
        Math.abs(cross) < 1e-9 &&
        px >= Math.min(x1, x2) - 1e-9 &&
        px <= Math.max(x1, x2) + 1e-9 &&
        py >= Math.min(y1, y2) - 1e-9 &&
        py <= Math.max(y1, y2) + 1e-9
      );
    });
  const inside = (inner: PlanPoint[], outer: PlanPoint[]) =>
    area(outer) > area(inner) &&
    inLoop(centre(inner), outer) &&
    inner.every((p) => inLoop(p, outer) || onEdge(p, outer));

  return loops.map((loop, i) =>
    loops.map((_, j) => j).filter((j) => j !== i && inside(loop, loops[j])),
  );
}

// ---------- Phòng ----------

/** Theo thứ tự ưu tiên: phòng có giường là phòng ngủ dù có bàn làm việc; phòng có sofa + bếp mở là phòng khách. */
const ROOM_KINDS: ReadonlyArray<[RegExp, string]> = [
  [/BED|GIUONG/i, 'Phòng ngủ'],
  [/WC|TOILET|BATH|SHOWER|LAVABO|BASIN/i, 'Phòng tắm'],
  [/SOFA|TV/i, 'Phòng khách'],
  [/^KC-|KITCHEN|BEP|COOK|FRIDGE|TU-LANH/i, 'Bếp'],
  [/TABLE|DINING/i, 'Phòng ăn'],
  [/DESK|BAN-LAM-VIEC/i, 'Phòng làm việc'],
];
const MIN_ROOM_AREA = 1;
const MAX_GRID_CELLS = 300_000;
const ROOM_NAME_MAX_LENGTH = 90;
const UNNAMED_ROOM = 'Phòng';
/** Vùng giáp lan can, ngoài tường bao, không có chữ: khớp BALCONY ở `design-rooms.service.ts`. */
const BALCONY_ROOM = 'Ban công';

interface RoomLabel {
  name: string;
  at: PlanPoint;
}

/** Nội dung TEXT / MTEXT nếu trông giống tên phòng: bỏ mã định dạng MTEXT, số, kích thước, diện tích (`10.5 m2`). */
function roomLabelOf(raw: string | undefined): string | null {
  const text = (raw ?? '')
    .replace(/\\P/g, ' ')
    .replace(/\\[A-Za-z][^;\\]*;/g, '')
    .replace(/[{}]/g, '')
    .trim();
  if (text.length < 2 || !/\p{L}/u.test(text)) return null;
  if (/^[\d.,\s]+\s*(mm|cm|m|m2|m²)$/i.test(text)) return null;
  return text.slice(0, ROOM_NAME_MAX_LENGTH);
}

/**
 * Viền ngoài của vùng ô lưới: nối các cạnh ô giáp ngoài thành vòng (bên trong nằm bên trái, gặp điểm chạm thì rẽ trái),
 * lấy vòng lớn nhất, gộp cạnh thẳng hàng.
 */
function outlineOf(
  cells: readonly number[],
  patch: number,
  patchOf: Int32Array,
  nx: number,
  corner: (i: number, j: number) => PlanPoint,
): PlanPoint[] {
  const cornerId = (i: number, j: number) => j * (nx + 1) + i;
  const out = new Map<number, number[]>();
  const edge = (a: number, b: number) => {
    const list = out.get(a);
    if (list) list.push(b);
    else out.set(a, [b]);
  };
  for (const c of cells) {
    const i = c % nx;
    const j = (c - i) / nx;
    if (patchOf[c - nx] !== patch) edge(cornerId(i, j), cornerId(i + 1, j));
    if (patchOf[c + 1] !== patch) {
      edge(cornerId(i + 1, j), cornerId(i + 1, j + 1));
    }
    if (patchOf[c + nx] !== patch) {
      edge(cornerId(i + 1, j + 1), cornerId(i, j + 1));
    }
    if (patchOf[c - 1] !== patch) edge(cornerId(i, j + 1), cornerId(i, j));
  }
  const xy = (id: number): [number, number] => [
    id % (nx + 1),
    Math.floor(id / (nx + 1)),
  ];
  const loopArea = (l: readonly number[]) =>
    Math.abs(
      l.reduce((s, id, n) => {
        const [x1, y1] = xy(id);
        const [x2, y2] = xy(l[(n + 1) % l.length]);
        return s + x1 * y2 - x2 * y1;
      }, 0),
    );
  let best: number[] = [];
  for (const start of out.keys()) {
    while (out.get(start)?.length) {
      const loop = [start];
      let prev = start;
      let at = (out.get(start) as number[]).pop() as number;
      while (at !== start) {
        loop.push(at);
        const options = out.get(at) as number[];
        const [px, py] = xy(prev);
        const [ax, ay] = xy(at);
        const left = options.findIndex((n) => {
          const [nx2, ny2] = xy(n);
          return (ax - px) * (ny2 - ay) - (ay - py) * (nx2 - ax) > 0;
        });
        prev = at;
        at = options.splice(Math.max(left, 0), 1)[0];
      }
      if (loopArea(loop) > loopArea(best)) best = loop;
    }
  }
  return best
    .filter((id, n) => {
      const [x0, y0] = xy(best[(n + best.length - 1) % best.length]);
      const [x1, y1] = xy(id);
      const [x2, y2] = xy(best[(n + 1) % best.length]);
      return (x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1) !== 0;
    })
    .map((id) => {
      const [x, y] = corner(...xy(id));
      return [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
    });
}

/**
 * Raster hóa mặt bằng: ô bị tường / đường tim / ô cửa / lan can chặn (cửa không nối hai phòng); vùng trống chạm biên là
 * bên ngoài; mỗi vùng trống liền nhau ≥ 1 m² là một phòng. Tên lấy theo chữ ở layer TEXT nằm trong phòng (gần nhãn
 * nhất), không có thì vùng ban công là "Ban công", còn lại theo đồ bên trong; trùng tên thì đánh số. Ghi `roomIndex`
 * vào từng block của `blocks`.
 * Ban công = vùng giáp lan can (dày `RAILING_THICKNESS`) và nằm ngoài tường bao (nhãn ngoài mọi viền ngoài của tường
 * kín; bản vẽ chỉ có đường tim thì lan can chiếm ≥ 1/4 viền vùng), nên lan can cầu thang trong phòng không biến phòng
 * thành ban công. Có sàn (SLAB) thì vùng ban công có ô nằm ngoài mọi sàn vẫn là bên ngoài. Cầu thang không chắn.
 */
function detectRooms(
  walls: CadWall[],
  segments: [PlanPoint, PlanPoint][],
  openings: CadOpening[],
  t: number,
  blocks: CadBlock[],
  labels: readonly RoomLabel[],
  extra: { railings: readonly CadRailing[]; slabs: readonly PlanPoint[][] } = {
    railings: [],
    slabs: [],
  },
): CadRoom[] {
  const railSegs = extra.railings.flatMap(({ points, closed }) => {
    const segs: [PlanPoint, PlanPoint][] = [];
    for (let i = 0; i < points.length - 1; i++) {
      segs.push([points[i], points[i + 1]]);
    }
    if (closed) segs.push([points[points.length - 1], points[0]]);
    return segs;
  });
  const pts = [
    ...walls.flatMap((w) => w.outer),
    ...segments.flat(),
    ...railSegs.flat(),
  ];
  if (!pts.length) return [];
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  let cell = 0.05;
  while (((maxX - minX) / cell) * ((maxY - minY) / cell) > MAX_GRID_CELLS) {
    cell *= 1.5;
  }
  const x0 = minX - cell;
  const y0 = minY - cell;
  const nx = Math.ceil((maxX - minX) / cell) + 3;
  const ny = Math.ceil((maxY - minY) / cell) + 3;
  const at = (i: number, j: number): PlanPoint => [
    x0 + (i + 0.5) * cell,
    y0 + (j + 0.5) * cell,
  ];

  const cuts = openings.map((o) => ({
    o,
    c: Math.cos(o.rotation),
    s: Math.sin(o.rotation),
  }));
  const blocked = new Uint8Array(nx * ny);
  // ô chỉ bị lan can chặn (không phải tường / cửa): để biết vùng nào giáp lan can
  const railCell = new Uint8Array(nx * ny);
  // nửa bề dày + nửa ô: lan can mỏng hơn ô lưới vẫn chặn liền một dải ô (không lọt qua khe chéo)
  const railReach = RAILING_THICKNESS / 2 + cell / 2;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const p = at(i, j);
      const wall =
        walls.some(
          (w) => inLoop(p, w.outer) && !w.holes.some((h) => inLoop(p, h)),
        ) ||
        segments.some((sg) => distToSeg(p, sg) <= t / 2) ||
        cuts.some(({ o, c, s }) => {
          const dx = p[0] - o.x;
          const dy = p[1] - o.y;
          const along = dx * c + dy * s;
          const across = -dx * s + dy * c;
          return (
            along >= -cell &&
            along <= o.width + cell &&
            Math.abs(across) <= t / 2 + cell
          );
        });
      const rail =
        !wall && railSegs.some((sg) => distToSeg(p, sg) <= railReach);
      blocked[j * nx + i] = wall || rail ? 1 : 0;
      railCell[j * nx + i] = rail ? 1 : 0;
    }
  }
  const loopWalls = walls.length > 0;
  const inFootprint = (p: PlanPoint) => walls.some((w) => inLoop(p, w.outer));
  const onSlab = (p: PlanPoint) =>
    extra.slabs.some((s) => inLoop(p, s) || distToLoop(p, s) <= cell);

  // đánh nhãn từng vùng trống; vùng chạm biên là bên ngoài
  const patchOf = new Int32Array(nx * ny).fill(-1);
  const rooms: {
    area: number;
    label: PlanPoint;
    boundary: PlanPoint[];
    balcony: boolean;
  }[] = [];
  const corner = (i: number, j: number): PlanPoint => [
    x0 + i * cell,
    y0 + j * cell,
  ];
  const roomOfPatch = new Map<number, number>();
  let patchCount = 0;
  for (let start = 0; start < nx * ny; start++) {
    if (blocked[start] || patchOf[start] !== -1) continue;
    const patch = patchCount++;
    const cells = [start];
    patchOf[start] = patch;
    let border = false;
    // số lần giáp ô bị chặn / giáp ô lan can (tỉ lệ lan can trên viền vùng)
    let blockedHits = 0;
    let railHits = 0;
    for (let q = 0; q < cells.length; q++) {
      const c = cells[q];
      const i = c % nx;
      const j = (c - i) / nx;
      if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) border = true;
      for (const [di, dj] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const a = i + di;
        const b = j + dj;
        if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
        const n = b * nx + a;
        if (!blocked[n]) {
          if (patchOf[n] === -1) {
            patchOf[n] = patch;
            cells.push(n);
          }
        } else {
          blockedHits++;
          if (railCell[n]) railHits++;
        }
      }
    }
    const area = cells.length * cell * cell;
    if (border || area < MIN_ROOM_AREA) continue;
    // nhãn đặt ở ô gần trọng tâm nhất (luôn nằm trong phòng, kể cả phòng chữ L)
    const centres = cells.map((c) => at(c % nx, Math.floor(c / nx)));
    const cx = centres.reduce((s, q) => s + q[0], 0) / centres.length;
    const cy = centres.reduce((s, q) => s + q[1], 0) / centres.length;
    let label = centres[0];
    let best = Infinity;
    for (const q of centres) {
      const d = (q[0] - cx) ** 2 + (q[1] - cy) ** 2;
      if (d < best) {
        best = d;
        label = q;
      }
    }
    const balcony =
      railHits > 0 &&
      (loopWalls ? !inFootprint(label) : railHits * 4 >= blockedHits);
    if (
      balcony &&
      extra.slabs.length &&
      cells.some((c) => !onSlab(at(c % nx, Math.floor(c / nx))))
    ) {
      continue; // lan can bao một vùng không có sàn: vẫn là bên ngoài
    }
    roomOfPatch.set(patch, rooms.length);
    rooms.push({
      area: Math.round(area * 100) / 100,
      label,
      boundary: outlineOf(cells, patch, patchOf, nx, corner),
      balcony,
    });
  }

  const roomAt = ([x, y]: PlanPoint) => {
    const i = Math.floor((x - x0) / cell);
    const j = Math.floor((y - y0) / cell);
    if (i < 0 || j < 0 || i >= nx || j >= ny) return -1;
    return roomOfPatch.get(patchOf[j * nx + i]) ?? -1;
  };
  /** Điểm nằm trong ô tường (đồ treo tường): lấy phòng của ô trống gần nhất, trong khoảng bề dày tường. */
  const roomNear = (p: PlanPoint) => {
    const found = roomAt(p);
    const i = Math.floor((p[0] - x0) / cell);
    const j = Math.floor((p[1] - y0) / cell);
    if (found >= 0 || i < 0 || j < 0 || i >= nx || j >= ny) return found;
    if (!blocked[j * nx + i]) return -1;
    const reach = Math.ceil(t / cell) + 2;
    let best = { room: -1, d: Infinity };
    for (
      let b = Math.max(0, j - reach);
      b <= Math.min(ny - 1, j + reach);
      b++
    ) {
      for (
        let a = Math.max(0, i - reach);
        a <= Math.min(nx - 1, i + reach);
        a++
      ) {
        const room = roomOfPatch.get(patchOf[b * nx + a]) ?? -1;
        const d = (a - i) ** 2 + (b - j) ** 2;
        if (room >= 0 && d < best.d) best = { room, d };
      }
    }
    return best.room;
  };
  for (const b of blocks) {
    const r = roomNear([b.x, b.y]);
    b.roomIndex = r >= 0 ? r : null;
  }

  const texts = rooms.map((): RoomLabel | null => null);
  for (const l of labels) {
    const r = roomAt(l.at);
    if (r < 0) continue;
    const dist = (q: RoomLabel) =>
      (q.at[0] - rooms[r].label[0]) ** 2 + (q.at[1] - rooms[r].label[1]) ** 2;
    const current = texts[r];
    if (!current || dist(l) < dist(current)) texts[r] = l;
  }

  const votes = rooms.map(() => new Map<number, number>());
  for (const b of blocks.filter((x) => x.layerKind === 'FURNITURE')) {
    const r = roomAt([b.x, b.y]);
    if (r < 0) continue;
    const kind = ROOM_KINDS.findIndex(([re]) => re.test(b.blockName));
    if (kind >= 0) votes[r].set(kind, (votes[r].get(kind) ?? 0) + 1);
  }
  const names = votes.map((v, r) => {
    const first = [...v.keys()].sort((a, b) => a - b)[0];
    return (
      texts[r]?.name ??
      (rooms[r].balcony
        ? BALCONY_ROOM
        : first === undefined
          ? UNNAMED_ROOM
          : ROOM_KINDS[first][1])
    );
  });
  const total: Record<string, number> = {};
  const seen: Record<string, number> = {};
  for (const n of names) total[n] = (total[n] ?? 0) + 1;
  return rooms.map((room, r) => {
    const n = names[r];
    const name = total[n] > 1 ? `${n} ${(seen[n] = (seen[n] ?? 0) + 1)}` : n;
    return {
      name,
      area: room.area,
      label: room.label,
      boundary: room.boundary,
      hasName: n !== UNNAMED_ROOM,
    };
  });
}

// ---------- Ghi: sửa văn bản DXF theo handle ----------

/** Một cặp group code / giá trị; `codeLine` giữ nguyên định dạng gốc (vd `  0`, ` 10`). */
interface DxfPair {
  code: number;
  codeLine: string;
  value: string;
}

interface Span {
  start: number;
  end: number;
}

const HEX_RE = /^[0-9A-F]+$/i;

const pair = (code: number, value: string): DxfPair => ({
  code,
  codeLine: String(code).padStart(3, ' '),
  value,
});

/** Số thực dạng DXF, không dùng ký hiệu mũ. */
const num = (n: number) => {
  const s = String(Number(n.toFixed(6)));
  return s.includes('.') ? s : `${s}.0`;
};

/**
 * Áp MOVE / DELETE (tìm INSERT trong ENTITIES theo group 5) và ADD (chèn INSERT mới cuối ENTITIES, handle lấy từ
 * `$HANDSEED`, không thấp hơn handle lớn nhất đang có, rồi cập nhật `$HANDSEED`; `keepHandle` dùng lại handle cũ nếu
 * file chưa có). Chỉ nhận block đã có trong BLOCKS
 * nên không chép BLOCK / BLOCK_RECORD. Giữ kiểu xuống dòng của file gốc.
 */
function applyChanges(
  base: Buffer,
  changes: readonly CadLayoutChange[],
): AppliedLayout | null {
  const text = base.toString('utf8');
  if (text.startsWith('AutoCAD Binary DXF')) return null;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  while (lines.length && lines.at(-1) === '') lines.pop();
  if (lines.length % 2 !== 0) return null;
  const pairs: DxfPair[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isInteger(code)) return null;
    pairs.push({ code, codeLine: lines[i], value: lines[i + 1] });
  }
  const val = (i: number) => pairs[i].value.trim();
  const sectionOf = (name: string): Span | null => {
    const start = pairs.findIndex(
      (p, i) =>
        p.code === 0 &&
        val(i) === 'SECTION' &&
        pairs[i + 1]?.code === 2 &&
        val(i + 1) === name,
    );
    if (start < 0) return null;
    const end = pairs.findIndex(
      (p, i) => i > start && p.code === 0 && val(i) === 'ENDSEC',
    );
    return end < 0 ? null : { start, end };
  };
  const entities = sectionOf('ENTITIES');
  if (!entities) return null;

  const defined = new Set<string>();
  const blocks = sectionOf('BLOCKS');
  if (blocks) {
    for (let i = blocks.start; i < blocks.end; i++) {
      if (pairs[i].code !== 0 || val(i) !== 'BLOCK') continue;
      for (let j = i + 1; j < blocks.end && pairs[j].code !== 0; j++) {
        if (pairs[j].code === 2) defined.add(val(j));
      }
    }
  }

  // Thực thể trong ENTITIES: [start, end) theo các cặp group 0
  const spans: Span[] = [];
  for (let i = entities.start + 2; i < entities.end; i++) {
    if (pairs[i].code !== 0) continue;
    const last = spans.at(-1);
    if (last) last.end = i;
    spans.push({ start: i, end: entities.end });
  }
  const codeIn = (s: Span, code: number) => {
    for (let i = s.start + 1; i < s.end; i++) {
      if (pairs[i].code === code) return i;
    }
    return -1;
  };
  const inserts = new Map<string, Span>();
  let owner: string | null = null;
  let subclassed = false;
  for (const s of spans) {
    if (val(s.start) !== 'INSERT') continue;
    const h = codeIn(s, 5);
    if (h >= 0) inserts.set(val(h).toUpperCase(), s);
    const o = codeIn(s, 330);
    if (owner === null && o >= 0) owner = val(o);
    if (codeIn(s, 100) >= 0) subclassed = true;
  }

  // Handle mới: max($HANDSEED, handle lớn nhất + 1)
  let seedIndex = -1;
  let maxHandle = 0n;
  const used = new Set<bigint>();
  pairs.forEach((p, i) => {
    if (p.code === 9 && val(i) === '$HANDSEED' && pairs[i + 1]?.code === 5) {
      seedIndex = i + 1;
    } else if ((p.code === 5 || p.code === 105) && HEX_RE.test(val(i))) {
      const h = BigInt(`0x${val(i)}`);
      if (i !== seedIndex) used.add(h);
      if (h > maxHandle && i !== seedIndex) maxHandle = h;
    }
  });
  const seed =
    seedIndex >= 0 && HEX_RE.test(val(seedIndex))
      ? BigInt(`0x${val(seedIndex)}`)
      : 0n;
  let next = seed > maxHandle ? seed : maxHandle + 1n;

  const skipped: AppliedLayout['skipped'] = [];
  const addedHandles: AppliedLayout['addedHandles'] = [];
  const edits = new Map<number, CadLayoutChange>();
  const added: DxfPair[] = [];
  changes.forEach((c, index) => {
    if (c.op !== 'DELETE' && !defined.has(c.blockName)) {
      skipped.push({ index, reason: 'BLOCK_NOT_IN_BASE' });
      return;
    }
    if (c.op === 'ADD') {
      const wanted =
        c.keepHandle && c.handle && HEX_RE.test(c.handle)
          ? BigInt(`0x${c.handle}`)
          : null;
      const reuse = wanted !== null && wanted > 0n && !used.has(wanted);
      const id = reuse ? wanted : next;
      used.add(id);
      if (id >= next) next = id + 1n;
      const handle = id.toString(16).toUpperCase();
      addedHandles.push({ index, handle });
      added.push(
        pair(0, 'INSERT'),
        pair(5, handle),
        ...(owner !== null ? [pair(330, owner)] : []),
        ...(subclassed ? [pair(100, 'AcDbEntity')] : []),
        pair(8, c.layer),
        ...(subclassed ? [pair(100, 'AcDbBlockReference')] : []),
        pair(2, c.blockName),
        pair(10, num(c.insert.x)),
        pair(20, num(c.insert.y)),
        pair(30, '0.0'),
        ...(c.scale.x !== 1 ? [pair(41, num(c.scale.x))] : []),
        ...(c.scale.y !== 1 ? [pair(42, num(c.scale.y))] : []),
        ...(c.rotation !== 0 ? [pair(50, num(c.rotation))] : []),
      );
      return;
    }
    const span = c.handle ? inserts.get(c.handle.toUpperCase()) : undefined;
    if (!span || edits.has(span.start)) {
      skipped.push({ index, reason: 'HANDLE_NOT_FOUND' });
      return;
    }
    edits.set(span.start, c);
  });

  const spanAt = new Map(spans.map((s) => [s.start, s]));
  const out: DxfPair[] = [];
  for (let i = 0; i < pairs.length;) {
    if (i === entities.end) out.push(...added);
    const change = edits.get(i);
    if (!change) {
      out.push(
        i === seedIndex
          ? { ...pairs[i], value: next.toString(16).toUpperCase() }
          : pairs[i],
      );
      i += 1;
      continue;
    }
    const span = spanAt.get(i) as Span;
    if (change.op === 'DELETE') {
      // INSERT có thuộc tính (66 = 1): bỏ cả ATTRIB … SEQEND theo sau
      let end = span.end;
      const follows = codeIn(span, 66);
      if (follows >= 0 && val(follows) === '1') {
        let k = spans.indexOf(span) + 1;
        while (k < spans.length && val(spans[k].start) !== 'SEQEND') k++;
        if (k < spans.length) end = spans[k].end;
      }
      i = end;
      continue;
    }
    out.push(...moveInsert(pairs.slice(span.start, span.end), change));
    i = span.end;
  }
  const body = out.map((p) => `${p.codeLine}${eol}${p.value}`).join(eol);
  return { data: Buffer.from(`${body}${eol}`, 'utf8'), addedHandles, skipped };
}

/** Ghi lại layer, block, điểm chèn, tỉ lệ, góc xoay của một INSERT; code thiếu thì chèn đúng thứ tự (10…43, 50). */
function moveInsert(entity: DxfPair[], c: CadLayoutChange): DxfPair[] {
  const set = new Map<number, string>([
    [8, c.layer],
    [2, c.blockName],
    [10, num(c.insert.x)],
    [20, num(c.insert.y)],
    [41, num(c.scale.x)],
    [42, num(c.scale.y)],
    [50, num(c.rotation)],
  ]);
  const out = entity.map((p) =>
    set.has(p.code) ? { ...p, value: set.get(p.code) as string } : p,
  );
  const ensure = (code: number, after: readonly number[]) => {
    if (out.some((p) => p.code === code)) return;
    let at = -1;
    for (const a of after) {
      const i = out.findIndex((p) => p.code === a);
      if (i > at) at = i;
    }
    out.splice(at + 1, 0, pair(code, set.get(code) as string));
  };
  if (c.scale.x !== 1) ensure(41, [10, 20, 30]);
  if (c.scale.y !== 1) ensure(42, [10, 20, 30, 41]);
  if (c.rotation !== 0) ensure(50, [10, 20, 30, 41, 42, 43]);
  return out;
}
