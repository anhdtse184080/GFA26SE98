import type { CadBlock, CadDrawing } from '../../common/ports/cad-files.js';
import type { DesignElement } from './entities/design-element.entity.js';
import {
  DesignVersion,
  type SceneJson,
} from './entities/design-version.entity.js';

/** Sai số so điểm chèn / tỉ lệ / góc giữa hai file (đơn vị bản vẽ, độ). */
export const LAYOUT_EPSILON = 1e-6;

/** Một thay đổi đồ (INSERT ở layer đồ) giữa file gốc và file mới của một tầng, khớp theo handle. */
export interface DetectedLayoutChange {
  op: 'ADD' | 'MOVE' | 'DELETE';
  /** ADD / MOVE: block trong file mới; DELETE: block trong file gốc. */
  block: CadBlock;
  /** MOVE / DELETE: block trong file gốc. */
  before: CadBlock | null;
  /** MOVE / DELETE: phòng của món ở version gốc (`design_elements.room_id`); không rõ → `null`. */
  oldRoomId: string | null;
  /** ADD / MOVE: phòng ở điểm mới (theo `boundary`); DELETE → `null`. */
  next: { roomId: string | null; name: string | null } | null;
}

/**
 * So file mới với file gốc của một tầng theo handle, chỉ INSERT ở layer đồ (FURNITURE, LIGHTING, WALL-ITEM): món cùng
 * handle mà khác vị trí / block → MOVE, handle chỉ có ở file mới → ADD, chỉ có ở file gốc → DELETE. Phòng cũ lấy từ
 * `elements` (món của version gốc), phòng mới tìm theo `boundary` của `sceneJson` (đồ treo tường: phòng gần nhất trong
 * bề dày tường, tường chung mơ hồ → `null`). Thứ tự: theo file mới (ADD / MOVE) rồi theo file gốc (DELETE).
 * Dùng chung cho Member upload theo phòng và Lead upload cả tầng (phòng đang giao cho Member).
 */
export function detectLayoutChanges(input: {
  floorId: string;
  sceneJson: SceneJson | null;
  wallThickness: number;
  base: CadDrawing;
  uploaded: CadDrawing;
  elements: readonly DesignElement[];
}): DetectedLayoutChange[] {
  const { floorId, base, uploaded } = input;
  const byHandle = (blocks: readonly CadBlock[]) =>
    new Map(blocks.flatMap((b) => (b.handle ? [[b.handle, b] as const] : [])));
  const baseByHandle = byHandle(base.blocks);
  const upByHandle = byHandle(uploaded.blocks);
  const roomOfHandle = new Map(
    input.elements.flatMap((e) =>
      e.dxfHandle ? [[e.dxfHandle, e.roomId] as const] : [],
    ),
  );
  const oldRoomOf = (b: CadBlock) =>
    (b.handle ? roomOfHandle.get(b.handle) : null) ?? null;
  const roomAt = (b: CadBlock) =>
    DesignVersion.roomNear(
      input.sceneJson,
      floorId,
      [b.x, b.y],
      input.wallThickness,
    );

  const changes: DetectedLayoutChange[] = [];
  for (const b of uploaded.blocks) {
    const before = b.handle ? baseByHandle.get(b.handle) : undefined;
    if (before && !blockChanged(before, b)) continue;
    changes.push(
      before
        ? {
            op: 'MOVE',
            block: b,
            before,
            oldRoomId: oldRoomOf(before),
            next: roomAt(b),
          }
        : {
            op: 'ADD',
            block: b,
            before: null,
            oldRoomId: null,
            next: roomAt(b),
          },
    );
  }
  for (const b of base.blocks) {
    if (!b.handle || upByHandle.has(b.handle)) continue;
    changes.push({
      op: 'DELETE',
      block: b,
      before: b,
      oldRoomId: oldRoomOf(b),
      next: null,
    });
  }
  return changes;
}

/** Cùng handle nhưng khác điểm chèn, góc xoay, tỉ lệ, block hoặc layer. */
export function blockChanged(a: CadBlock, b: CadBlock): boolean {
  const differs = (x: number, y: number) => Math.abs(x - y) > LAYOUT_EPSILON;
  return (
    differs(a.insert.x, b.insert.x) ||
    differs(a.insert.y, b.insert.y) ||
    differs(a.rotationDeg, b.rotationDeg) ||
    differs(a.xScale, b.xScale) ||
    differs(a.yScale, b.yScale) ||
    a.blockName !== b.blockName ||
    a.layer.toUpperCase() !== b.layer.toUpperCase()
  );
}
