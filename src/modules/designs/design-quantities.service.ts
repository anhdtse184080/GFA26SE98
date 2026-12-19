import { Injectable } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { BusinessRuleError } from '../../common/errors/index.js';
import { formatVnd } from '../../common/mail-templates/mail-layout.js';
import type { CadScene, PlanPoint } from '../../common/ports/cad-files.js';
import type { CostCategory } from '../catalog/entities/product-category.entity.js';
import { ContractsService } from '../contracts/contracts.service.js';
import type { ProductUnit } from '../products/entities/product.entity.js';
import { ProductsService } from '../products/products.service.js';
import type { Project } from '../projects/entities/project.entity.js';
import { CommentsRepository } from './comments.repository.js';
import { Comment } from './entities/comment.entity.js';
import type {
  DesignElement,
  DesignElementType,
} from './entities/design-element.entity.js';
import { ProductSelection } from './entities/product-selection.entity.js';
import type { DesignVersion } from './entities/design-version.entity.js';
import { DesignsService } from './designs.service.js';

/** Chiều cao giả định của ô cửa (mét) khi trừ diện tích tường: DXF chỉ có bề rộng cửa. */
export const ASSUMED_DOOR_HEIGHT = 2.1;
export const ASSUMED_WINDOW_HEIGHT = 1.4;
/** Từ mức này (% hạn mức) trở lên là "gần hạn mức". */
const NEAR_BUDGET_PERCENT = 90;
/** Vượt hạn mức quá mức này (%) thì không gửi được bản cho khách (quy tắc 10: > 30% → giảm hạng mục). */
export const MAX_OVER_BUDGET_PERCENT = 30;
/** Cửa cách viền phòng tối đa (bề dày tường + khoảng này, mét) thì tính là cửa của phòng. */
const OPENING_TOLERANCE = 0.05;

export type BudgetState = 'WITHIN' | 'NEAR' | 'OVER';
/** Giá của dòng: sản phẩm đã chọn (giá chốt), ước tính theo giá trung vị danh mục, hoặc không có giá. */
export type PriceSource = 'SELECTED' | 'ESTIMATE' | 'NONE';

/** Tiền dạng chuỗi VND 2 chữ số thập phân. */
export interface BudgetSummary {
  budgetMin: string;
  budgetMax: string;
  tolerancePercent: string;
  /** `budget_max × (1 + dung sai/100)` */
  limit: string;
  /** `contracts.total_design_fee`; chưa có hợp đồng → 0 */
  designFee: string;
  /** Tiền các món đã chọn (giá chốt `unit_price_snapshot`) */
  chosenTotal: string;
  /** Tiền ước tính các món chưa chọn (giá trung vị của danh mục) */
  estimatedTotal: string;
  /** chosenTotal + estimatedTotal + designFee */
  total: string;
  /** limit − total (âm = vượt) */
  remaining: string;
  /** total / limit × 100, 1 chữ số thập phân */
  usedPercent: number;
  state: BudgetState;
}

export interface QuantityItem {
  elementId: string;
  name: string;
  elementType: DesignElementType;
  categoryName: string | null;
  costCategory: CostCategory;
  widthMm: number | null;
  depthMm: number | null;
  heightMm: number | null;
  quantity: string;
  unit: ProductUnit;
  product: {
    id: string;
    name: string;
    sku: string;
    supplierName: string | null;
  } | null;
  unitPrice: string | null;
  lineTotal: string | null;
  priceSource: PriceSource;
}

export interface RoomQuantities {
  /** `null` = vùng chưa đặt tên / món ngoài mọi phòng */
  roomId: string | null;
  name: string;
  /** m², null = không có phòng trong bản vẽ (nhóm món ngoài phòng) */
  floorArea: number | null;
  /** m, null = bản vẽ cũ không có viền phòng */
  perimeter: number | null;
  /** m²: chu vi × cao tường − diện tích cửa; null khi không có chu vi */
  wallArea: number | null;
  doorCount: number;
  windowCount: number;
  itemCount: number;
  chosenCount: number;
  /** Tiền đã chọn + ước tính của phòng */
  itemsTotal: string;
  items: QuantityItem[];
}

export interface FloorQuantities {
  floorId: string;
  floorName: string;
  level: number;
  wallHeight: number | null;
  rooms: RoomQuantities[];
}

export interface VersionQuantities {
  version: DesignVersion;
  label: string;
  project: Project;
  assumptions: { doorHeight: number; windowHeight: number };
  budget: BudgetSummary;
  /** Theo nhóm dự toán (đã chọn + ước tính, chưa gồm phí thiết kế) */
  costBreakdown: Record<CostCategory, string>;
  totals: {
    floorArea: number;
    wallArea: number;
    itemCount: number;
    chosenCount: number;
  };
  floors: FloorQuantities[];
}

/** Bản gửi khách vượt hạn mức (tiền dạng chuỗi VND). */
export interface BudgetOverrun {
  total: string;
  limit: string;
  overBy: string;
  overPercent: number;
}

const COST_KEYS: readonly CostCategory[] = [
  'FURNITURE',
  'FINISHING',
  'LIGHTING',
  'DECOR',
  'OTHER',
];

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Bảng khối lượng & dự toán của bản vẽ (v24, góp ý hội đồng: thiết kế có khối lượng và ràng buộc chi phí ban đầu).
 * Tính lúc xem từ dữ liệu đã có, không lưu: diện tích sàn / chu vi / diện tích tường theo phòng (`scene_json`), từng
 * món (kích thước, số lượng, sản phẩm, giá chốt), món chưa chọn ước tính theo giá trung vị danh mục, so với ngân sách
 * dự án. Kiểm tra ngân sách khi Lead gửi bản RENDER_3D cho khách (`DesignProductsService.saveEdit`).
 * Tách khỏi các service khác của module vì đều đã vượt ~600 dòng.
 */
@Injectable()
export class DesignQuantitiesService {
  constructor(
    private readonly designs: DesignsService,
    private readonly products: ProductsService,
    private readonly contracts: ContractsService,
    private readonly comments: CommentsRepository,
  ) {}

  /**
   * Khối lượng & dự toán của bản Layout / Products (người xem được version).
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `CONCEPT_NOT_SUPPORTED`
   */
  async getQuantities(
    versionId: string,
    actor: AuthUser,
  ): Promise<VersionQuantities> {
    const { version, project } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    const [elements, floors, labels, designFee] = await Promise.all([
      this.designs.findVersionElements(version.id),
      this.designs.apartmentFloors(project),
      this.designs.labelsOfStage(version),
      this.designFeeOf(project.id),
    ]);
    const unchosenCategories = [
      ...new Set(
        elements.flatMap((e) =>
          !e.selection && e.categoryId ? [e.categoryId] : [],
        ),
      ),
    ];
    const medians =
      await this.products.findChoosablePriceMedians(unchosenCategories);

    const breakdown = new Map<CostCategory, Decimal>(
      COST_KEYS.map((k) => [k, new Decimal(0)]),
    );
    let chosenTotal = new Decimal(0);
    let estimatedTotal = new Decimal(0);
    const itemOf = (e: DesignElement): QuantityItem => {
      const line = this.itemOf(e, medians);
      if (line.lineTotal) {
        const amount = new Decimal(line.lineTotal);
        breakdown.set(
          line.costCategory,
          breakdown.get(line.costCategory)!.plus(amount),
        );
        if (line.priceSource === 'SELECTED')
          chosenTotal = chosenTotal.plus(amount);
        else estimatedTotal = estimatedTotal.plus(amount);
      }
      return line;
    };

    const floorById = new Map(floors.map((f) => [f.id, f]));
    const sceneFloors = version.sceneJson?.floors ?? [];
    const floorIds = [
      ...sceneFloors.map((f) => f.floorId),
      ...new Set(elements.map((e) => e.floorId)),
    ].filter((id, i, all) => all.indexOf(id) === i);
    const result: FloorQuantities[] = floorIds.map((floorId) => {
      const scene = sceneFloors.find((f) => f.floorId === floorId)?.scene;
      const floorElements = elements.filter((e) => e.floorId === floorId);
      const rooms = this.roomsOf(scene ?? null, floorElements, itemOf);
      const floor = floorById.get(floorId);
      return {
        floorId,
        floorName: floor?.name ?? 'Tầng',
        level: floor?.level ?? 0,
        wallHeight: scene?.wallHeight ?? null,
        rooms,
      };
    });
    result.sort((a, b) => a.level - b.level);

    const allRooms = result.flatMap((f) => f.rooms);
    return {
      version,
      label: labels.get(version.id) ?? '',
      project,
      assumptions: {
        doorHeight: ASSUMED_DOOR_HEIGHT,
        windowHeight: ASSUMED_WINDOW_HEIGHT,
      },
      budget: this.budgetOf(project, designFee, chosenTotal, estimatedTotal),
      costBreakdown: Object.fromEntries(
        COST_KEYS.map((k) => [k, breakdown.get(k)!.toFixed(2)]),
      ) as Record<CostCategory, string>,
      totals: {
        floorArea: round2(allRooms.reduce((s, r) => s + (r.floorArea ?? 0), 0)),
        wallArea: round2(allRooms.reduce((s, r) => s + (r.wallArea ?? 0), 0)),
        itemCount: allRooms.reduce((s, r) => s + r.itemCount, 0),
        chosenCount: allRooms.reduce((s, r) => s + r.chosenCount, 0),
      },
      floors: result,
    };
  }

  /**
   * Bảng khối lượng dạng file CSV (cùng quyền xem với `getQuantities`).
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `CONCEPT_NOT_SUPPORTED`
   */
  async downloadCsv(
    versionId: string,
    actor: AuthUser,
  ): Promise<{ data: Buffer; contentType: string; fileName: string }> {
    const q = await this.getQuantities(versionId, actor);
    const stage = q.version.versionType === 'LAYOUT_2D' ? 'layout' : 'products';
    return {
      data: this.renderCsv(q),
      contentType: 'text/csv; charset=utf-8',
      fileName: `khoi-luong-${q.project.code}-${stage}-${q.label || q.version.versionNo}.csv`,
    };
  }

  /** Bảng khối lượng dạng CSV (UTF-8 có BOM để Excel đọc đúng tiếng Việt). */
  private renderCsv(q: VersionQuantities): Buffer {
    const cell = (v: string) =>
      /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    const row = (cells: (string | number | null)[]) =>
      cells.map((c) => cell(c === null ? '' : String(c))).join(',');
    const lines: string[] = [
      row([`Bảng khối lượng & dự toán – ${q.project.code} – ${q.label}`]),
      row([
        `Giả định: cửa đi cao ${ASSUMED_DOOR_HEIGHT} m, cửa sổ cao ${ASSUMED_WINDOW_HEIGHT} m; món chưa chọn ước tính theo giá trung vị danh mục`,
      ]),
      '',
      row([
        'Tầng',
        'Phòng',
        'Diện tích sàn (m²)',
        'Chu vi (m)',
        'Diện tích tường (m²)',
        'Cửa đi',
        'Cửa sổ',
        'Món',
        'Kích thước (mm)',
        'Sản phẩm',
        'Nhà cung cấp',
        'Số lượng',
        'Đơn giá',
        'Thành tiền',
        'Nguồn giá',
      ]),
    ];
    const size = (i: QuantityItem) =>
      [i.widthMm, i.depthMm, i.heightMm].every((v) => v === null)
        ? ''
        : [i.widthMm, i.depthMm, i.heightMm].map((v) => v ?? '?').join('×');
    const source: Record<PriceSource, string> = {
      SELECTED: 'Đã chọn',
      ESTIMATE: 'Ước tính',
      NONE: 'Chưa có giá',
    };
    for (const f of q.floors) {
      for (const r of f.rooms) {
        lines.push(
          row([
            f.floorName,
            r.name,
            r.floorArea,
            r.perimeter,
            r.wallArea,
            r.doorCount,
            r.windowCount,
            '',
            '',
            '',
            '',
            '',
            '',
            r.itemsTotal,
            '',
          ]),
        );
        for (const i of r.items) {
          lines.push(
            row([
              f.floorName,
              r.name,
              '',
              '',
              '',
              '',
              '',
              i.categoryName ?? i.name,
              size(i),
              i.product?.name ?? '',
              i.product?.supplierName ?? '',
              i.quantity,
              i.unitPrice,
              i.lineTotal,
              source[i.priceSource],
            ]),
          );
        }
      }
    }
    const b = q.budget;
    lines.push(
      '',
      row(['', 'Tổng diện tích sàn (m²)', q.totals.floorArea]),
      row(['', 'Tổng diện tích tường (m²)', q.totals.wallArea]),
      row(['', 'Tiền món đã chọn', b.chosenTotal]),
      row(['', 'Ước tính món chưa chọn', b.estimatedTotal]),
      row(['', 'Phí thiết kế', b.designFee]),
      row(['', 'Tổng dự toán', b.total]),
      row(['', 'Hạn mức ngân sách', b.limit]),
      row(['', 'Còn lại', b.remaining]),
    );
    return Buffer.from(`﻿${lines.join('\r\n')}\r\n`, 'utf8');
  }

  /**
   * Lead gửi bản RENDER_3D cho khách (mỗi lần lưu): tổng tiền món đã chọn + phí thiết kế so với hạn mức
   * `budget_max × (1 + dung sai)`. Trong hạn mức → `null`. Vượt ≤ 30% → cần lý do (gửi kèm cho khách); vượt > 30% → chặn.
   * Chạy trong transaction của bên gọi.
   * @throws BusinessRuleError `OVER_BUDGET_REASON_REQUIRED` | `OVER_BUDGET_LIMIT`
   */
  async checkSubmissionBudget(
    project: Project,
    chosenTotal: string,
    reason: string | null,
  ): Promise<BudgetOverrun | null> {
    const limit = this.limitOf(project);
    const total = new Decimal(chosenTotal).plus(
      await this.designFeeOf(project.id),
    );
    if (total.lte(limit)) return null;
    const overBy = total.minus(limit);
    const overrun: BudgetOverrun = {
      total: total.toFixed(2),
      limit: limit.toFixed(2),
      overBy: overBy.toFixed(2),
      overPercent: limit.gt(0)
        ? overBy.div(limit).times(100).toDecimalPlaces(1).toNumber()
        : 100,
    };
    if (overrun.overPercent > MAX_OVER_BUDGET_PERCENT) {
      throw new BusinessRuleError(
        'OVER_BUDGET_LIMIT',
        `Bản này vượt ngân sách quá ${MAX_OVER_BUDGET_PERCENT}%: hãy giảm hạng mục hoặc chọn mẫu rẻ hơn (có thể dùng AI gợi ý combo tiết kiệm)`,
        { ...overrun, maxOverPercent: MAX_OVER_BUDGET_PERCENT },
      );
    }
    if (!reason) {
      throw new BusinessRuleError(
        'OVER_BUDGET_REASON_REQUIRED',
        'Bản này vượt ngân sách của khách: hãy ghi lý do để gửi kèm cho khách',
        { ...overrun, maxOverPercent: MAX_OVER_BUDGET_PERCENT },
      );
    }
    return overrun;
  }

  /**
   * Ghi lý do vượt ngân sách thành comment chung `OVER_BUDGET_REASON` trên bản vừa gửi (RESOLVED: bản ghi cho khách đọc
   * trong tab Comments, không chặn duyệt). Chạy trong transaction của bên gọi.
   */
  async noteOverBudget(
    versionId: string,
    authorId: string,
    reason: string,
    overrun: BudgetOverrun,
  ): Promise<void> {
    const content =
      `Vượt ngân sách ${formatVnd(overrun.overBy)} (${overrun.overPercent.toString().replace('.', ',')}%): ` +
      `tổng ${formatVnd(overrun.total)}, hạn mức ${formatVnd(overrun.limit)}.\nLý do: ${reason}`;
    await this.comments.save(
      Object.assign(new Comment(), {
        designVersionId: versionId,
        designElementId: null,
        floorId: null,
        parentCommentId: null,
        authorId,
        content,
        pinPosition: null,
        status: 'RESOLVED',
        addressedInVersionId: null,
        proposedProductId: null,
        systemKind: 'OVER_BUDGET_REASON',
      } satisfies Partial<Comment>),
    );
  }

  // ---------- Nội bộ ----------

  private async designFeeOf(projectId: string): Promise<string> {
    const terms = await this.contracts.findTermsByProject(projectId);
    return terms?.totalDesignFee ?? '0.00';
  }

  /** Quy tắc 10: `budget_max × (1 + tolerance/100)`. */
  private limitOf(project: Project): Decimal {
    return new Decimal(project.budgetMax).times(
      new Decimal(project.budgetTolerancePercent).div(100).plus(1),
    );
  }

  private budgetOf(
    project: Project,
    designFee: string,
    chosenTotal: Decimal,
    estimatedTotal: Decimal,
  ): BudgetSummary {
    const limit = this.limitOf(project);
    const total = chosenTotal.plus(estimatedTotal).plus(designFee);
    const usedPercent = limit.gt(0)
      ? total.div(limit).times(100).toDecimalPlaces(1).toNumber()
      : 0;
    return {
      budgetMin: project.budgetMin,
      budgetMax: project.budgetMax,
      tolerancePercent: project.budgetTolerancePercent,
      limit: limit.toFixed(2),
      designFee: new Decimal(designFee).toFixed(2),
      chosenTotal: chosenTotal.toFixed(2),
      estimatedTotal: estimatedTotal.toFixed(2),
      total: total.toFixed(2),
      remaining: limit.minus(total).toFixed(2),
      usedPercent,
      state: total.gt(limit)
        ? 'OVER'
        : usedPercent >= NEAR_BUDGET_PERCENT
          ? 'NEAR'
          : 'WITHIN',
    };
  }

  private itemOf(e: DesignElement, medians: Map<string, string>): QuantityItem {
    const selection = e.selection ?? null;
    const product = selection?.product ?? null;
    const median = e.categoryId ? medians.get(e.categoryId) : undefined;
    const base = {
      elementId: e.id,
      name: e.name,
      elementType: e.elementType,
      categoryName: e.category?.name ?? null,
      costCategory: e.category?.costCategory ?? 'OTHER',
      widthMm: e.widthMm,
      depthMm: e.depthMm,
      heightMm: e.heightMm,
    };
    if (selection) {
      return {
        ...base,
        quantity: selection.quantity,
        unit: product?.unit ?? 'PIECE',
        product: product
          ? {
              id: product.id,
              name: product.name,
              sku: product.sku,
              supplierName: product.supplier?.companyName ?? null,
            }
          : null,
        unitPrice: selection.unitPriceSnapshot,
        lineTotal: ProductSelection.lineTotal(selection),
        priceSource: 'SELECTED',
      };
    }
    return {
      ...base,
      quantity: '1.00',
      unit: 'PIECE',
      product: null,
      unitPrice: median ?? null,
      lineTotal: median ?? null,
      priceSource: median ? 'ESTIMATE' : 'NONE',
    };
  }

  /** Phòng của một tầng theo `scene.rooms` (kèm khối lượng hình học) + nhóm món ngoài phòng. */
  private roomsOf(
    scene: CadScene | null,
    elements: readonly DesignElement[],
    itemOf: (e: DesignElement) => QuantityItem,
  ): RoomQuantities[] {
    const rooms: RoomQuantities[] = [];
    const used = new Set<string>();
    for (const room of scene?.rooms ?? []) {
      const roomElements = room.roomId
        ? elements.filter((e) => e.roomId === room.roomId)
        : [];
      for (const e of roomElements) used.add(e.id);
      const geometry = this.geometryOf(scene!, room.boundary ?? null);
      rooms.push(
        this.roomOf(
          room.roomId ?? null,
          room.hasName ? room.name : 'Vùng chưa đặt tên',
          round2(room.area),
          geometry,
          roomElements.map(itemOf),
        ),
      );
    }
    const rest = elements.filter((e) => !used.has(e.id));
    if (rest.length) {
      rooms.push(
        this.roomOf(
          null,
          'Ngoài phòng / chưa xác định',
          null,
          { perimeter: null, wallArea: null, doorCount: 0, windowCount: 0 },
          rest.map(itemOf),
        ),
      );
    }
    return rooms;
  }

  private roomOf(
    roomId: string | null,
    name: string,
    floorArea: number | null,
    geometry: {
      perimeter: number | null;
      wallArea: number | null;
      doorCount: number;
      windowCount: number;
    },
    items: QuantityItem[],
  ): RoomQuantities {
    return {
      roomId,
      name,
      floorArea,
      ...geometry,
      itemCount: items.length,
      chosenCount: items.filter((i) => i.priceSource === 'SELECTED').length,
      itemsTotal: items
        .reduce((s, i) => s.plus(i.lineTotal ?? 0), new Decimal(0))
        .toFixed(2),
      items,
    };
  }

  /**
   * Chu vi theo viền phòng; cửa của phòng = trung điểm ô cửa cách viền ≤ bề dày tường (cửa giữa 2 phòng tính cho cả
   * hai, vì cả hai mặt tường đều hoàn thiện); diện tích tường = chu vi × cao tường − diện tích cửa (cao giả định).
   */
  private geometryOf(
    scene: CadScene,
    boundary: PlanPoint[] | null,
  ): {
    perimeter: number | null;
    wallArea: number | null;
    doorCount: number;
    windowCount: number;
  } {
    if (!boundary || boundary.length < 3) {
      return { perimeter: null, wallArea: null, doorCount: 0, windowCount: 0 };
    }
    const edges = boundary.map(
      (p, i) => [p, boundary[(i + 1) % boundary.length]] as const,
    );
    const perimeter = edges.reduce(
      (s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]),
      0,
    );
    const reach = scene.wallThickness + OPENING_TOLERANCE;
    let doorCount = 0;
    let windowCount = 0;
    let openingArea = 0;
    for (const o of scene.openings) {
      const mid: PlanPoint = [
        o.x + (Math.cos(o.rotation) * o.width) / 2,
        o.y + (Math.sin(o.rotation) * o.width) / 2,
      ];
      const near = edges.some(
        ([a, b]) => distanceToSegment(mid, a, b) <= reach,
      );
      if (!near) continue;
      if (o.type === 'DOOR') {
        doorCount++;
        openingArea +=
          o.width * Math.min(ASSUMED_DOOR_HEIGHT, scene.wallHeight);
      } else {
        windowCount++;
        openingArea +=
          o.width * Math.min(ASSUMED_WINDOW_HEIGHT, scene.wallHeight);
      }
    }
    return {
      perimeter: round2(perimeter),
      wallArea: round2(Math.max(0, perimeter * scene.wallHeight - openingArea)),
      doorCount,
      windowCount,
    };
  }
}

function distanceToSegment(p: PlanPoint, a: PlanPoint, b: PlanPoint): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t =
    len2 === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2),
        );
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
