import { describe, expect, it } from 'vitest';
import { DesignUploadsService } from '../../src/modules/designs/design-uploads.service.js';

type PlacedItem = {
  roomId: string | null;
  blockName: string;
  x: number;
  y: number;
  rotationDeg: number;
};

/** Method private của DesignUploadsService; không cần dependency nên dựng service không qua constructor. */
const service = Object.create(DesignUploadsService.prototype) as {
  changedMemberRooms(
    before: readonly PlacedItem[],
    after: readonly PlacedItem[],
    memberRooms: ReadonlySet<string>,
  ): string[];
};
const changedMemberRooms = (
  before: readonly PlacedItem[],
  after: readonly PlacedItem[],
  memberRooms: ReadonlySet<string>,
) => service.changedMemberRooms(before, after, memberRooms);

const item = (
  roomId: string | null,
  blockName: string,
  x: number,
  y: number,
  rotationDeg = 0,
): PlacedItem => ({ roomId, blockName, x, y, rotationDeg });

const MEMBER = new Set(['bed1']);

describe('DesignUploadsService.changedMemberRooms', () => {
  const before = [
    item('bed1', 'BED-01', 2, 3),
    item('bed1', 'LAMP', 1, 1, 90),
    item('kitchen', 'FRIDGE', 8, 2),
  ];

  it('member room unchanged, Lead edits another room → nothing', () => {
    const after = [
      item('bed1', 'LAMP', 1, 1, 90),
      item('bed1', 'BED-01', 2.001, 3),
      item('kitchen', 'FRIDGE', 9, 2),
      item('kitchen', 'STOVE', 7, 2),
    ];
    expect(changedMemberRooms(before, after, MEMBER)).toEqual([]);
  });

  it('Lead file furnishes the member room differently → the room is reported', () => {
    const after = [
      item('bed1', 'BED-02', 2, 3),
      item('bed1', 'LAMP', 1, 1, 90),
      item('kitchen', 'FRIDGE', 8, 2),
    ];
    expect(changedMemberRooms(before, after, MEMBER)).toEqual(['bed1']);
  });

  it('moved, rotated, added or removed items count as changes', () => {
    const variants = [
      [item('bed1', 'BED-01', 2.5, 3), item('bed1', 'LAMP', 1, 1, 90)],
      [item('bed1', 'BED-01', 2, 3), item('bed1', 'LAMP', 1, 1, 0)],
      [item('bed1', 'BED-01', 2, 3)],
      [...before, item('bed1', 'CHAIR', 0, 0)],
    ];
    for (const after of variants) {
      expect(changedMemberRooms(before, after, MEMBER)).toEqual(['bed1']);
    }
  });

  it('empty member room filled by the Lead → reported', () => {
    expect(
      changedMemberRooms([], [item('bed1', 'BED-01', 2, 3)], MEMBER),
    ).toEqual(['bed1']);
  });

  it('rotation 360° equals 0°, duplicates are counted', () => {
    const twoLamps = [item('bed1', 'LAMP', 1, 1), item('bed1', 'LAMP', 1, 1)];
    expect(
      changedMemberRooms(
        twoLamps,
        [item('bed1', 'LAMP', 1, 1, 360), item('bed1', 'LAMP', 1, 1)],
        MEMBER,
      ),
    ).toEqual([]);
    expect(
      changedMemberRooms(twoLamps, [item('bed1', 'LAMP', 1, 1)], MEMBER),
    ).toEqual(['bed1']);
  });

  it('no member rooms → nothing', () => {
    expect(changedMemberRooms(before, [], new Set())).toEqual([]);
  });
});
