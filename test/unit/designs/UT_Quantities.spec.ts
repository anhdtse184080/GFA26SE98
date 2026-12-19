import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BusinessRuleError } from '../../../src/common/errors/index.js';
import type { CadScene } from '../../../src/common/ports/cad-files.js';
import { ContractsService } from '../../../src/modules/contracts/contracts.service.js';
import { CommentsRepository } from '../../../src/modules/designs/comments.repository.js';
import {
  ASSUMED_DOOR_HEIGHT,
  ASSUMED_WINDOW_HEIGHT,
  DesignQuantitiesService,
} from '../../../src/modules/designs/design-quantities.service.js';
import { DesignsService } from '../../../src/modules/designs/designs.service.js';
import type { DesignElement } from '../../../src/modules/designs/entities/design-element.entity.js';
import type { DesignVersion } from '../../../src/modules/designs/entities/design-version.entity.js';
import { ProductsService } from '../../../src/modules/products/products.service.js';
import type { Project } from '../../../src/modules/projects/entities/project.entity.js';
import { DxfCadFiles } from '../../../src/infrastructure/dxf-cad-files.js';
import { mockOf } from '../../helpers/mocks.js';

const FLOOR_ID = 'f0000000-0000-4000-8000-000000000001';
const project = {
  id: 'p0000000-0000-4000-8000-000000000001',
  code: 'PRJ-QTY',
  budgetMin: '80000000.00',
  budgetMax: '100000000.00',
  budgetTolerancePercent: '10.00',
} as Project;

function setup(
  scene: CadScene | null,
  elements: Partial<DesignElement>[],
  designFee: string | null,
) {
  const designs = mockOf(DesignsService);
  const version = {
    id: 'v0000000-0000-4000-8000-000000000001',
    versionNo: 1,
    versionType: 'RENDER_3D',
    sceneJson: scene ? { floors: [{ floorId: FLOOR_ID, scene }] } : null,
  } as DesignVersion;
  designs.getAccessibleDrawingVersion.mockResolvedValue({ version, project });
  designs.findVersionElements.mockResolvedValue(elements as DesignElement[]);
  designs.apartmentFloors.mockResolvedValue([
    { id: FLOOR_ID, name: 'Tầng 1', level: 1 },
  ] as never);
  designs.labelsOfStage.mockResolvedValue(new Map([[version.id, 'v1']]));
  const products = mockOf(ProductsService);
  products.findChoosablePriceMedians.mockResolvedValue(
    new Map([['cat-bed', '15000000.00']]),
  );
  const contracts = mockOf(ContractsService);
  contracts.findTermsByProject.mockResolvedValue(
    designFee === null
      ? null
      : { totalDesignFee: designFee, maxRevisionsPerStage: 3 },
  );
  const comments = mockOf(CommentsRepository);
  return new DesignQuantitiesService(designs, products, contracts, comments);
}

const actor = { id: 'u1', role: 'DESIGNER' } as never;

describe('DesignQuantitiesService – khối lượng theo phòng', () => {
  it('đọc DXF thật: diện tích tường = chu vi × cao tường − diện tích cửa (cao giả định)', async () => {
    const drawing = new DxfCadFiles().readDxf(
      readFileSync(
        new URL('../../fixtures/cad/nha-pho-tang-1.dxf', import.meta.url),
      ),
      { wallHeight: 3 },
    )!;
    const scene = drawing.scene;
    expect(scene.openings.length).toBeGreaterThan(0);
    const q = await setup(scene, [], null).getQuantities('v', actor);
    const rooms = q.floors[0].rooms.filter((r) => r.perimeter !== null);
    expect(rooms.length).toBeGreaterThan(0);
    expect(
      rooms.reduce((s, r) => s + r.doorCount + r.windowCount, 0),
    ).toBeGreaterThan(0);
    for (const r of rooms) {
      expect(r.wallArea!).toBeLessThanOrEqual(
        r.perimeter! * scene.wallHeight + 0.01,
      );
      expect(r.wallArea!).toBeGreaterThanOrEqual(
        r.perimeter! * scene.wallHeight -
          (r.doorCount * ASSUMED_DOOR_HEIGHT +
            r.windowCount * ASSUMED_WINDOW_HEIGHT) *
            2.5 -
          0.01,
      );
    }
    expect(q.totals.floorArea).toBeCloseTo(
      rooms.reduce((s, r) => s + (r.floorArea ?? 0), 0),
      1,
    );
  });

  it('phòng vuông 4 × 4 m, một cửa đi 0,9 m: tường = 16 × 2,7 − 0,9 × 2,1', async () => {
    const scene: CadScene = {
      unitScale: 1,
      wallHeight: 2.7,
      wallThickness: 0.2,
      walls: [],
      wallSegments: [],
      openings: [
        {
          handle: 'D1',
          blockName: 'DOOR',
          type: 'DOOR',
          x: 1,
          y: -0.1,
          rotation: 0,
          width: 0.9,
          wallKind: null,
          wallIndex: null,
        },
        {
          handle: 'W9',
          blockName: 'WIN',
          type: 'WINDOW',
          x: 20,
          y: 20,
          rotation: 0,
          width: 1.2,
          wallKind: null,
          wallIndex: null,
        },
      ],
      rooms: [
        {
          name: 'Phòng ngủ',
          area: 16,
          label: [2, 2],
          boundary: [
            [0, 0],
            [4, 0],
            [4, 4],
            [0, 4],
          ],
          hasName: true,
          roomId: 'r1',
        },
      ],
      warnings: [],
    };
    const q = await setup(
      scene,
      [
        {
          id: 'e1',
          roomId: 'r1',
          floorId: FLOOR_ID,
          name: 'Giường',
          elementType: 'FURNITURE',
          categoryId: 'cat-bed',
          category: { name: 'Giường', costCategory: 'FURNITURE' } as never,
          widthMm: 1800,
          depthMm: 2000,
          heightMm: 900,
          selection: null,
        },
        {
          id: 'e2',
          roomId: 'r1',
          floorId: FLOOR_ID,
          name: 'Tủ áo',
          elementType: 'FURNITURE',
          categoryId: 'cat-wardrobe',
          category: { name: 'Tủ áo', costCategory: 'FURNITURE' } as never,
          widthMm: 1600,
          depthMm: 600,
          heightMm: 2400,
          selection: {
            quantity: '1.00',
            unitPriceSnapshot: '20000000.00',
            product: { id: 'pr', name: 'Tủ áo gỗ', sku: 'S1', unit: 'PIECE' },
          } as never,
        },
      ],
      '10000000.00',
    ).getQuantities('v', actor);
    const room = q.floors[0].rooms[0];
    expect(room).toMatchObject({
      perimeter: 16,
      doorCount: 1,
      windowCount: 0,
      chosenCount: 1,
      itemCount: 2,
    });
    expect(room.wallArea).toBeCloseTo(16 * 2.7 - 0.9 * 2.1, 2);
    expect(room.items.map((i) => i.priceSource)).toEqual([
      'ESTIMATE',
      'SELECTED',
    ]);
    expect(q.budget).toMatchObject({
      limit: '110000000.00',
      chosenTotal: '20000000.00',
      estimatedTotal: '15000000.00',
      designFee: '10000000.00',
      total: '45000000.00',
      remaining: '65000000.00',
      state: 'WITHIN',
    });
  });
});

describe('DesignQuantitiesService – ràng buộc ngân sách khi gửi bản', () => {
  const service = () => setup(null, [], '10000000.00');

  it('trong hạn mức → không cần lý do', async () => {
    await expect(
      service().checkSubmissionBudget(project, '100000000.00', null),
    ).resolves.toBeNull();
  });

  it('vượt ≤ 30% không có lý do → OVER_BUDGET_REASON_REQUIRED, có lý do → trả mức vượt', async () => {
    await expect(
      service().checkSubmissionBudget(project, '110000000.00', null),
    ).rejects.toMatchObject({
      code: 'OVER_BUDGET_REASON_REQUIRED',
      details: {
        total: '120000000.00',
        limit: '110000000.00',
        overBy: '10000000.00',
        overPercent: 9.1,
      },
    });
    await expect(
      service().checkSubmissionBudget(
        project,
        '110000000.00',
        'Khách muốn sofa da thật',
      ),
    ).resolves.toMatchObject({ overBy: '10000000.00' });
  });

  it('vượt > 30% → OVER_BUDGET_LIMIT kể cả khi có lý do', async () => {
    const error = await service()
      .checkSubmissionBudget(project, '140000000.00', 'Lý do bất kỳ đủ dài')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error).toMatchObject({ code: 'OVER_BUDGET_LIMIT' });
  });
});
