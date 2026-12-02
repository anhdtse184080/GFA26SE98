/** Món như nhau khi cùng block, cùng tâm (làm tròn 1 cm) và cùng góc (làm tròn 0,1°). */
function signature(
  blockName: string,
  x: number,
  y: number,
  rotationDeg: number,
): string {
  const r = (v: number, step: number) => Math.round(v / step);
  return [
    blockName,
    r(x, 0.01),
    r(y, 0.01),
    r(((rotationDeg % 360) + 360) % 360, 0.1),
  ].join('|');
}

export interface PlacedItem {
  roomId: string | null;
  blockName: string;
  x: number;
  y: number;
  rotationDeg: number;
}

/**
 * Phòng (trong `memberRooms`) mà đồ trong đó khác giữa bản cha và file Lead vừa upload: thêm, xóa, dời, xoay hoặc đổi
 * block. So theo nội dung, không theo handle, vì file Lead tự vẽ lại có handle khác hẳn.
 */
export function changedMemberRooms(
  before: readonly PlacedItem[],
  after: readonly PlacedItem[],
  memberRooms: ReadonlySet<string>,
): string[] {
  const count = (items: readonly PlacedItem[]) => {
    const byRoom = new Map<string, Map<string, number>>();
    for (const item of items) {
      if (!item.roomId || !memberRooms.has(item.roomId)) continue;
      const sigs = byRoom.get(item.roomId) ?? new Map<string, number>();
      const sig = signature(item.blockName, item.x, item.y, item.rotationDeg);
      sigs.set(sig, (sigs.get(sig) ?? 0) + 1);
      byRoom.set(item.roomId, sigs);
    }
    return byRoom;
  };
  const was = count(before);
  const now = count(after);
  const same = (a?: Map<string, number>, b?: Map<string, number>) =>
    (a?.size ?? 0) === (b?.size ?? 0) &&
    [...(a ?? [])].every(([sig, n]) => b?.get(sig) === n);
  return [...new Set([...was.keys(), ...now.keys()])].filter(
    (roomId) => !same(was.get(roomId), now.get(roomId)),
  );
}
