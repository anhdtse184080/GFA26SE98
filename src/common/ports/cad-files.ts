export const CAD_FILES = Symbol('CAD_FILES');

/** Điểm trên mặt bằng `[x, y]`, mét. */
export type PlanPoint = [number, number];

/** Tường vẽ bằng polyline kín: viền ngoài + các lỗ (phòng nằm trong tường bao). */
export interface CadWall {
  outer: PlanPoint[];
  holes: PlanPoint[][];
}

export interface CadOpening {
  handle: string | null;
  blockName: string;
  type: 'DOOR' | 'WINDOW';
  /** Điểm chèn (đầu ô cửa), mét. */
  x: number;
  y: number;
  /** Hướng ô cửa chạy dọc tường, radian. */
  rotation: number;
  /** Bề rộng ô cửa, mét. */
  width: number;
  /**
   * Tường chứa ô cửa (để frontend khoét lỗ 3D): `'wall'` = chỉ số trong `walls`,
   * `'segment'` = chỉ số trong `wallSegments`. Không nằm trên tường nào → cả hai `null` (kèm cảnh báo).
   */
  wallKind: 'wall' | 'segment' | null;
  wallIndex: number | null;
}

/** Phòng tự nhận từ tường + cửa; `roomId` nối với bảng `rooms` (gán lúc upload). */
export interface CadRoom {
  name: string;
  /** m² */
  area: number;
  /** Điểm đặt nhãn, luôn nằm trong phòng. */
  label: PlanPoint;
  /** Viền ngoài của phòng, mét (theo lưới, gộp cạnh thẳng hàng); version cũ không có. */
  boundary?: PlanPoint[];
  /** `false` = không có chữ ở layer TEXT và không có đồ để đặt tên. */
  hasName: boolean;
  /** Dòng `rooms` của phòng; `null` = vùng chưa đặt tên; version cũ không có. */
  roomId?: string | null;
}

/** Lan can (layer RAILING): polyline / LINE, mét; `closed` = polyline kín. */
export interface CadRailing {
  points: PlanPoint[];
  closed: boolean;
}

/** Vùng sàn thấp hơn sàn nhà. */
export interface CadSunkenFloor {
  /** Viền ngoài, mét. */
  outline: PlanPoint[];
  /** Thấp hơn sàn nhà bao nhiêu, mét. */
  depth: number;
}

/**
 * Phần bản vẽ không phải vật thể: lưu vào `design_versions.scene_json`.
 * `railings` / `railingHeight` / `slabs` / `stairs` / `sunken` chỉ có khi file có layer tương ứng (version cũ không có).
 */
export interface CadScene {
  /** Mét trên một đơn vị bản vẽ (theo `$INSUNITS`). */
  unitScale: number;
  /** Mét. */
  wallHeight: number;
  /** Mét. */
  wallThickness: number;
  walls: CadWall[];
  /** Tường vẽ bằng đường tim (LINE / polyline hở). */
  wallSegments: [PlanPoint, PlanPoint][];
  openings: CadOpening[];
  rooms: CadRoom[];
  /** Lan can ban công / cầu thang (layer RAILING); khi tìm phòng là vật chắn như tường, so cấu trúc như tường. */
  railings?: CadRailing[];
  /** Chiều cao lan can, mét (có khi có `railings`). */
  railingHeight?: number;
  /** Mặt sàn (polyline kín ở layer SLAB), mét: ô ngoài mọi sàn không thành ban công. */
  slabs?: PlanPoint[][];
  /** Viền ngoài cầu thang (polyline kín ở layer STAIR), mét; không chắn khi tìm phòng. */
  stairs?: PlanPoint[][];
  /** Sàn hạ cốt (polyline kín ở layer SUNKEN / GENKAN / THEM), ví dụ thềm thay giày sau cửa chính. */
  sunken?: CadSunkenFloor[];
  warnings: string[];
}

/** Nhóm layer của block: đồ nội thất, đèn, đồ treo tường. */
export type CadLayerKind = 'FURNITURE' | 'LIGHTING' | 'WALL_ITEM';

/** Một block INSERT là vật thể (thành `design_elements`). */
export interface CadBlock {
  /** Handle AutoCAD (DXF group 5), viết hoa; không có → `null`. */
  handle: string | null;
  blockName: string;
  layer: string;
  layerKind: CadLayerKind;
  /** Tâm footprint, mét. */
  x: number;
  y: number;
  rotationDeg: number;
  widthMm: number;
  depthMm: number;
  /** Chỉ số trong `CadScene.rooms` của phòng chứa món; ngoài mọi phòng → `null`. */
  roomIndex: number | null;
  /** Điểm chèn INSERT (group 10/20), đơn vị bản vẽ (chưa nhân `unitScale`). */
  insert: { x: number; y: number };
  xScale: number;
  yScale: number;
}

export interface CadDrawing {
  scene: CadScene;
  blocks: CadBlock[];
  /** Tên các block có định nghĩa trong section BLOCKS. */
  blockNames: string[];
}

/**
 * Một thay đổi vị trí đồ (INSERT ở layer đồ) áp vào file DXF theo handle. `insert` theo đơn vị bản vẽ.
 * ADD: `handle` là handle trong file Member upload (chỉ để đối chiếu), file tổng cấp handle mới; `keepHandle` → dùng
 * lại chính `handle` nếu file chưa có handle đó (trả món Lead lỡ xóa về đúng món cũ), không thì cấp mới.
 */
export interface CadLayoutChange {
  op: 'ADD' | 'DELETE' | 'MOVE';
  handle: string | null;
  blockName: string;
  insert: { x: number; y: number };
  rotation: number;
  scale: { x: number; y: number };
  layer: string;
  keepHandle?: boolean;
}

export interface AppliedLayout {
  data: Buffer;
  /** Handle ADD trong file Member → handle mới trong file tổng (theo thứ tự `changes`, khóa = chỉ số change). */
  addedHandles: { index: number; handle: string }[];
  /** Thay đổi không áp được: MOVE/DELETE không thấy handle, ADD có block chưa định nghĩa. */
  skipped: {
    index: number;
    reason: 'HANDLE_NOT_FOUND' | 'BLOCK_NOT_IN_BASE';
  }[];
}

/** Đọc file CAD. Hàm thuần, không I/O ngoài; gọi trước khi lưu file. */
export interface CadFiles {
  /** Không phải DXF dạng text đọc được → `null`. */
  readDxf(data: Buffer, options: { wallHeight: number }): CadDrawing | null;
  /**
   * Áp thay đổi vào file DXF gốc bằng cách sửa văn bản (chỉ đụng INSERT liên quan trong ENTITIES), cấp handle mới
   * cho ADD từ `$HANDSEED` và cập nhật `$HANDSEED`. Không phải DXF text đọc được → `null`.
   */
  applyLayoutChanges(
    base: Buffer,
    changes: readonly CadLayoutChange[],
  ): AppliedLayout | null;
}
