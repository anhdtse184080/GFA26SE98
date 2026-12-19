import { randomUUID } from 'node:crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type {
  CadBlock,
  CadDrawing,
  CadFiles,
  CadLayoutChange,
} from '../../../src/common/ports/cad-files.js';
import { Floor } from '../../../src/modules/apartments/entities/floor.entity.js';
import { CatalogService } from '../../../src/modules/catalog/catalog.service.js';
import { ProductCategory } from '../../../src/modules/catalog/entities/product-category.entity.js';
import { CommentsRepository } from '../../../src/modules/designs/comments.repository.js';
import { DesignCommentsService } from '../../../src/modules/designs/design-comments.service.js';
import { DesignConceptsService } from '../../../src/modules/designs/design-concepts.service.js';
import { DesignLayoutReopenService } from '../../../src/modules/designs/design-layout-reopen.service.js';
import { DesignQuantitiesService } from '../../../src/modules/designs/design-quantities.service.js';
import { DesignProductsService } from '../../../src/modules/designs/design-products.service.js';
import { DesignRoomUploadsService } from '../../../src/modules/designs/design-room-uploads.service.js';
import { DesignRoomsService } from '../../../src/modules/designs/design-rooms.service.js';
import { DesignUploadsService } from '../../../src/modules/designs/design-uploads.service.js';
import { DesignVersionsRepository } from '../../../src/modules/designs/design-versions.repository.js';
import { DesignsService } from '../../../src/modules/designs/designs.service.js';
import { Comment } from '../../../src/modules/designs/entities/comment.entity.js';
import { DesignAsset } from '../../../src/modules/designs/entities/design-asset.entity.js';
import { DesignElement } from '../../../src/modules/designs/entities/design-element.entity.js';
import { DesignVersion } from '../../../src/modules/designs/entities/design-version.entity.js';
import { ProductSelection } from '../../../src/modules/designs/entities/product-selection.entity.js';
import { RevisionRequest } from '../../../src/modules/designs/entities/revision-request.entity.js';
import { RoomEditDraft } from '../../../src/modules/designs/entities/room-edit-draft.entity.js';
import { RevisionRequestsRepository } from '../../../src/modules/designs/revision-requests.repository.js';
import { RoomEditDraftsRepository } from '../../../src/modules/designs/room-edit-drafts.repository.js';
import { Product } from '../../../src/modules/products/entities/product.entity.js';
import { ProductsService } from '../../../src/modules/products/products.service.js';
import type { ProjectStatus } from '../../../src/modules/projects/entities/project.entity.js';
import type { Quotation } from '../../../src/modules/quotations/entities/quotation.entity.js';
import { SupplierProfile } from '../../../src/modules/users/entities/supplier-profile.entity.js';
import { QuotationsRepository } from '../../../src/modules/quotations/quotations.repository.js';
import {
  build,
  makeDesignVersion,
  makeQuotation,
  mockOf,
  uuid,
} from '../../helpers/index.js';
import { createContractsHarness } from '../contracts/contracts-harness.js';
import { ProjectNotificationsService } from '../../../src/modules/projects/project-notifications.service.js';

/** CadFiles giả: trả bản vẽ được cấu hình theo nội dung file (`drawings`), file lạ → `null` (không phải DXF). */
export class FakeCadFiles implements CadFiles {
  readonly drawings = new Map<string, CadDrawing>();
  applied: CadLayoutChange[][] = [];

  register(content: string, drawing: CadDrawing): Buffer {
    this.drawings.set(content, drawing);
    return Buffer.from(content);
  }

  readDxf(data: Buffer): CadDrawing | null {
    const d = this.drawings.get(data.toString());
    return d ? structuredClone(d) : null;
  }

  applyLayoutChanges(base: Buffer, changes: readonly CadLayoutChange[]) {
    this.applied.push([...changes]);
    return {
      data: Buffer.concat([base, Buffer.from(`\n# ${changes.length} changes`)]),
      addedHandles: changes.flatMap((c, index) =>
        c.op === 'ADD'
          ? [
              {
                index,
                handle: c.keepHandle && c.handle ? c.handle : `N${index}`,
              },
            ]
          : [],
      ),
      skipped: [],
    };
  }
}

export function block(overrides: Partial<CadBlock> = {}): CadBlock {
  return {
    handle: 'A1',
    blockName: 'SOFA-01',
    layer: 'FURNITURE',
    layerKind: 'FURNITURE',
    x: 1,
    y: 1,
    rotationDeg: 0,
    widthMm: 2000,
    depthMm: 900,
    roomIndex: 0,
    insert: { x: 1000, y: 1000 },
    xScale: 1,
    yScale: 1,
    ...overrides,
  };
}

/** Bản vẽ một tầng: 1 phòng vuông 5×5 m (0..5), các block truyền vào. */
export function drawing(blocks: CadBlock[]): CadDrawing {
  return {
    scene: {
      unitScale: 0.001,
      wallHeight: 2.7,
      wallThickness: 0.1,
      walls: [],
      wallSegments: [],
      openings: [],
      rooms: [
        {
          name: 'Phòng khách',
          area: 25,
          label: [2.5, 2.5],
          boundary: [
            [0, 0],
            [5, 0],
            [5, 5],
            [0, 5],
          ],
          hasName: true,
        },
      ],
      warnings: [],
    },
    blocks,
    blockNames: [...new Set(blocks.map((b) => b.blockName))],
  };
}

/**
 * Toàn bộ service của module designs (thật) trên repo trong bộ nhớ; ProjectsService / ContractsService / UsersService
 * thật (từ harness hợp đồng: hợp đồng ACTIVE, 4 đợt chuẩn, đợt cọc PAID). ApartmentsService, ProductsService,
 * CatalogService là mock; CadFiles giả.
 */
export async function createDesignsHarness(
  options: {
    projectStatus?: ProjectStatus;
    floors?: number;
    cad?: CadFiles;
  } = {},
) {
  const c = createContractsHarness({
    projectStatus: options.projectStatus ?? 'IN_DESIGN',
  });
  const contract = await c.addContract({
    status: 'ACTIVE',
    esignStatus: 'AWAITING_CUSTOMER',
  });
  contract.esignStatus = 'SIGNED';
  contract.milestones!.find((m) => m.stageType === 'DEPOSIT')!.status = 'PAID';
  const milestone = (stage: string) =>
    contract.milestones!.find((m) => m.stageType === stage)!;
  c.repo.findMilestoneByStageForUpdate.mockImplementation((_cid, stage) =>
    Promise.resolve(milestone(stage)),
  );

  // ---------- Căn hộ: tầng + phòng ----------
  const apartmentId = c.project.apartmentId!;
  const floors = Array.from({ length: options.floors ?? 1 }, (_, i) =>
    build(Floor, {
      id: uuid(),
      apartmentId,
      level: i + 1,
      name: `Tầng ${i + 1}`,
      floorHeightMm: 3000,
    }),
  );
  const roomIdByFloor = new Map(floors.map((f) => [f.id, uuid()]));
  const apartments = c.apartments;
  apartments.getFloors.mockResolvedValue(floors);
  apartments.createFloors.mockResolvedValue([]);
  apartments.getWithRooms.mockResolvedValue({
    id: apartmentId,
    rooms: floors.map((f) => ({
      id: roomIdByFloor.get(f.id),
      floorId: f.id,
      name: 'Phòng khách',
    })),
  } as never);
  apartments.findOrCreateRooms.mockImplementation((_a, floorId, inputs) =>
    Promise.resolve(
      inputs.map((i) => ({
        id: roomIdByFloor.get(floorId) ?? uuid(),
        floorId,
        name: i.name,
      })) as never,
    ),
  );

  // ---------- design_versions / elements / assets / selections ----------
  const versionStore = new Map<string, DesignVersion>();
  const elementStore = new Map<string, DesignElement>();
  const assetStore = new Map<string, DesignAsset>();
  const productStore = new Map<string, Product>();
  const versions = mockOf(DesignVersionsRepository);
  const stageOf = (projectId: string, type: string) =>
    [...versionStore.values()]
      .filter((v) => v.projectId === projectId && v.versionType === type)
      .sort((a, b) => a.versionNo - b.versionNo);
  const withSelectionProduct = (e: DesignElement) => {
    if (e.selection)
      e.selection.product = productStore.get(e.selection.productId);
    return e;
  };
  versions.findById.mockImplementation((id) =>
    Promise.resolve(versionStore.get(id) ?? null),
  );
  versions.findByStage.mockImplementation((p, t) =>
    Promise.resolve(stageOf(p, t)),
  );
  versions.findByStageForUpdate.mockImplementation((p, t) =>
    Promise.resolve(stageOf(p, t)),
  );
  versions.findElements.mockImplementation((vid) =>
    Promise.resolve(
      [...elementStore.values()]
        .filter((e) => e.designVersionId === vid)
        .map(withSelectionProduct),
    ),
  );
  versions.findElementById.mockImplementation((id) =>
    Promise.resolve(elementStore.get(id) ?? null),
  );
  versions.findElementWithVersion.mockImplementation((id) => {
    const e = elementStore.get(id);
    if (e) e.designVersion = versionStore.get(e.designVersionId);
    return Promise.resolve(e ?? null);
  });
  versions.findSelectionsWithProducts.mockImplementation((vid) =>
    Promise.resolve(
      [...elementStore.values()]
        .filter((e) => e.designVersionId === vid && e.selection)
        .map((e) => withSelectionProduct(e).selection!),
    ),
  );
  versions.findDrawings.mockImplementation((vid) =>
    Promise.resolve(
      [...assetStore.values()].filter(
        (a) => a.designVersionId === vid && a.assetType === 'DRAWING_2D',
      ),
    ),
  );
  versions.findAssetsByVersion.mockImplementation((vid, types) =>
    Promise.resolve(
      [...assetStore.values()].filter(
        (a) => a.designVersionId === vid && types.includes(a.assetType),
      ),
    ),
  );
  versions.findAssetById.mockImplementation((id) =>
    Promise.resolve(assetStore.get(id) ?? null),
  );
  versions.insertAssets.mockImplementation((assets) => {
    for (const a of assets) {
      assetStore.set(
        a.id,
        build(DesignAsset, { ...a, createdAt: c.clock.now() }),
      );
    }
    return Promise.resolve();
  });
  versions.deleteAsset.mockImplementation((id) => {
    assetStore.delete(id);
    return Promise.resolve();
  });
  versions.createWithContent.mockImplementation((version, elements, assets) => {
    if (
      stageOf(version.projectId, version.versionType).some(
        (v) => v.versionNo === version.versionNo,
      )
    ) {
      return Promise.resolve(null);
    }
    version.id ??= randomUUID();
    version.createdAt ??= c.clock.now();
    versionStore.set(version.id, version);
    for (const e of elements) {
      const id = randomUUID();
      const element = build(DesignElement, {
        ...e,
        id,
        designVersionId: version.id,
        createdAt: c.clock.now(),
        selection: e.selection
          ? build(ProductSelection, {
              ...e.selection,
              id: randomUUID(),
              designElementId: id,
              createdAt: c.clock.now(),
            })
          : null,
      });
      elementStore.set(id, element);
    }
    for (const a of assets) {
      const id = randomUUID();
      assetStore.set(
        id,
        build(DesignAsset, {
          ...a,
          id,
          designVersionId: version.id,
          createdAt: c.clock.now(),
        }),
      );
    }
    return Promise.resolve(version);
  });
  versions.saveStatuses.mockResolvedValue();
  versions.saveSubmission.mockResolvedValue();
  versions.saveTexts.mockResolvedValue();

  // ---------- comments ----------
  const commentStore = new Map<string, Comment>();
  const comments = mockOf(CommentsRepository);
  const inScope = (
    cm: Comment,
    scope: {
      projectId: string;
      versionType: string;
      designVersionId: string;
      versionNo: number;
    },
  ) => {
    const v = versionStore.get(cm.designVersionId)!;
    return (
      cm.parentCommentId === null &&
      v.projectId === scope.projectId &&
      v.versionType === scope.versionType &&
      (cm.designVersionId === scope.designVersionId ||
        (v.versionNo < scope.versionNo && cm.status !== 'RESOLVED') ||
        cm.addressedInVersionId === scope.designVersionId)
    );
  };
  const withVersion = (cm: Comment) =>
    Object.assign(cm, { designVersion: versionStore.get(cm.designVersionId) });
  comments.findById.mockImplementation((id) => {
    const cm = commentStore.get(id);
    return Promise.resolve(cm ? withVersion(cm) : null);
  });
  comments.findDetailById.mockImplementation((id) => {
    const cm = commentStore.get(id);
    return Promise.resolve(cm ? withVersion(cm) : null);
  });
  comments.findByIds.mockImplementation((ids) =>
    Promise.resolve(
      ids.flatMap((id) =>
        commentStore.has(id) ? [withVersion(commentStore.get(id)!)] : [],
      ),
    ),
  );
  comments.findRootsInScope.mockImplementation((scope) =>
    Promise.resolve(
      [...commentStore.values()]
        .filter((cm) => inScope(cm, scope))
        .map(withVersion),
    ),
  );
  comments.countOpenRootsInScope.mockImplementation((scope) =>
    Promise.resolve(
      [...commentStore.values()].filter(
        (cm) => inScope(cm, scope) && cm.status === 'OPEN',
      ).length,
    ),
  );
  comments.findReplies.mockImplementation((ids) =>
    Promise.resolve(
      [...commentStore.values()].filter(
        (cm) => cm.parentCommentId !== null && ids.includes(cm.parentCommentId),
      ),
    ),
  );
  comments.save.mockImplementation((cm) => {
    cm.id ??= randomUUID();
    cm.createdAt ??= c.clock.now();
    commentStore.set(cm.id, cm);
    return Promise.resolve(cm);
  });
  comments.saveAll.mockImplementation((list) => {
    for (const cm of list) commentStore.set(cm.id, cm);
    return Promise.resolve([...list]);
  });

  // ---------- revision_requests ----------
  const revisionStore = new Map<string, RevisionRequest>();
  const revisions = mockOf(RevisionRequestsRepository);
  revisions.save.mockImplementation((r) => {
    r.id ??= randomUUID();
    r.createdAt ??= c.clock.now();
    revisionStore.set(r.id, r);
    return Promise.resolve(r);
  });
  revisions.saveAll.mockResolvedValue();
  revisions.findPendingByVersion.mockImplementation((vid) =>
    Promise.resolve(
      [...revisionStore.values()].filter(
        (r) => r.designVersionId === vid && r.isPending(),
      ),
    ),
  );
  revisions.findOpenByVersionSince.mockImplementation((vid, since) =>
    Promise.resolve(
      [...revisionStore.values()].filter(
        (r) =>
          r.designVersionId === vid &&
          r.status === 'OPEN' &&
          r.createdAt >= since,
      ),
    ),
  );

  // ---------- room_edit_drafts ----------
  const draftStore = new Map<string, RoomEditDraft>();
  const drafts = mockOf(RoomEditDraftsRepository);
  drafts.findByVersion.mockImplementation((vid) =>
    Promise.resolve(
      [...draftStore.values()].filter((d) => d.designVersionId === vid),
    ),
  );
  drafts.findByVersionAndRoom.mockImplementation((vid, roomId) =>
    Promise.resolve(
      [...draftStore.values()].find(
        (d) => d.designVersionId === vid && d.roomId === roomId,
      ) ?? null,
    ),
  );
  drafts.existsBySourceFileKey.mockResolvedValue(false);
  drafts.findByIds.mockImplementation((ids) =>
    Promise.resolve(
      ids.flatMap((id) => (draftStore.has(id) ? [draftStore.get(id)!] : [])),
    ),
  );
  drafts.save.mockImplementation((d) => {
    d.id ??= randomUUID();
    d.updatedAt = c.clock.now();
    draftStore.set(d.id, d);
    return Promise.resolve(d);
  });
  drafts.remove.mockImplementation((ids) => {
    for (const id of ids) draftStore.delete(id);
    return Promise.resolve();
  });

  // ---------- sản phẩm / danh mục ----------
  const products = mockOf(ProductsService);
  products.findCategoryIdsByBlockCodes.mockResolvedValue(new Map());
  products.findChoosable.mockImplementation(
    (filter: { ids?: readonly string[] }) =>
      Promise.resolve(
        [...productStore.values()].filter(
          (p) =>
            (!filter.ids || filter.ids.includes(p.id)) && p.status === 'ACTIVE',
        ),
      ) as never,
  );
  const catalog = mockOf(CatalogService);
  catalog.findActiveCategoryIdsByCodes.mockResolvedValue(new Map());
  // Danh mục đang hoạt động (enum cho tool search_products của trợ lý AI).
  catalog.listActiveCategories.mockResolvedValue([
    build(ProductCategory, {
      id: uuid(),
      code: 'SOFA',
      name: 'Sofa',
      isActive: true,
    }),
    build(ProductCategory, {
      id: uuid(),
      code: 'BED',
      name: 'Giường',
      isActive: true,
    }),
  ]);

  const cad = new FakeCadFiles();
  // `options.cad`: đọc / ghi DXF thật (test dùng file mẫu trong test/fixtures)
  const cadFiles: CadFiles = options.cad ?? cad;
  const events = new EventEmitter2();
  const notifications = new ProjectNotificationsService(c.users, c.mailer);
  const designs = new DesignsService(
    versions,
    revisions,
    c.projects,
    c.contracts,
    apartments,
    c.uow,
    c.storage,
    c.clock,
    comments,
    notifications,
  );
  const designComments = new DesignCommentsService(
    comments,
    versions,
    designs,
    products,
    c.uow,
  );
  const concepts = new DesignConceptsService(
    versions,
    designs,
    c.projects,
    c.uow,
    c.clock,
    c.storage,
    notifications,
  );
  const rooms = new DesignRoomsService(
    drafts,
    versions,
    designs,
    designComments,
    apartments,
    c.projects,
    products,
    c.uow,
  );
  const uploads = new DesignUploadsService(
    versions,
    designs,
    designComments,
    rooms,
    apartments,
    c.projects,
    catalog,
    products,
    c.contracts,
    drafts,
    c.uow,
    c.clock,
    c.storage,
    cadFiles,
  );
  const roomUploads = new DesignRoomUploadsService(
    drafts,
    versions,
    designs,
    rooms,
    uploads,
    c.projects,
    c.uow,
    c.clock,
    c.storage,
    cadFiles,
  );
  const designQuantities = new DesignQuantitiesService(
    designs,
    products,
    c.contracts,
    comments,
  );
  const designProducts = new DesignProductsService(
    versions,
    comments,
    designs,
    designComments,
    concepts,
    rooms,
    roomUploads,
    c.projects,
    products,
    c.contracts,
    designQuantities,
    c.uow,
    events,
    c.clock,
  );

  // ---------- quotations (chỉ repository: mở lại mặt bằng từ QUOTING) ----------
  // `quotationStates` = trạng thái đã ghi (saveState), tách khỏi object đang giữ để kiểm "không ghi gì".
  const quotationStore = new Map<string, Quotation>();
  const quotationStates = new Map<string, Quotation['status']>();
  const quotations = mockOf(QuotationsRepository);
  quotations.findLatestByProjectForUpdate.mockImplementation((projectId) =>
    Promise.resolve(
      [...quotationStore.values()]
        .filter(
          (q) => versionStore.get(q.designVersionId)?.projectId === projectId,
        )
        .sort((a, b) => b.revisionNo - a.revisionNo)[0] ?? null,
    ),
  );
  quotations.saveState.mockImplementation((q) => {
    quotationStates.set(q.id, q.status);
    return Promise.resolve();
  });
  const addQuotation = (
    version: DesignVersion,
    status: Quotation['status'],
    revisionNo = 1,
  ) => {
    const q = makeQuotation(status, {
      designVersionId: version.id,
      revisionNo,
    });
    quotationStore.set(q.id, q);
    quotationStates.set(q.id, status);
    return q;
  };

  const layoutReopen = new DesignLayoutReopenService(
    designs,
    comments,
    c.projects,
    c.users,
    quotations,
    c.uow,
    c.mailer,
  );

  // ---------- tiện ích dựng dữ liệu ----------
  const addVersion = (overrides: Partial<DesignVersion> = {}) => {
    const stage = stageOf(c.project.id, overrides.versionType ?? 'LAYOUT_2D');
    const v = makeDesignVersion({
      projectId: c.project.id,
      versionNo: (stage.at(-1)?.versionNo ?? 0) + 1,
      createdById: c.lead.id,
      status: 'SUBMITTED',
      submittedAt: c.clock.now(),
      ...overrides,
    });
    if (v.versionType !== 'CONCEPT' && v.sceneJson === null) {
      v.sceneJson = {
        floors: floors.map((f) => ({
          floorId: f.id,
          scene: {
            ...drawing([]).scene,
            rooms: [
              {
                ...drawing([]).scene.rooms[0],
                roomId: roomIdByFloor.get(f.id),
              },
            ],
          },
        })),
      } as never;
    }
    versionStore.set(v.id, v);
    return v;
  };
  const addElement = (
    version: DesignVersion,
    overrides: Partial<DesignElement> = {},
  ) => {
    const e = build(DesignElement, {
      id: uuid(),
      designVersionId: version.id,
      floorId: floors[0].id,
      roomId: roomIdByFloor.get(floors[0].id)!,
      categoryId: null,
      name: 'SOFA-01',
      elementType: 'FURNITURE',
      position: { x: 1, y: 1, rotation_deg: 0 },
      widthMm: 2000,
      depthMm: 900,
      heightMm: null,
      colorCode: null,
      note: null,
      dxfHandle: `H${elementStore.size + 1}`,
      blockName: 'SOFA-01',
      overrides: null,
      createdAt: c.clock.now(),
      selection: null,
      ...overrides,
    });
    elementStore.set(e.id, e);
    return e;
  };
  const addDrawingAsset = (
    version: DesignVersion,
    floor = floors[0],
    content = 'BASE-DXF',
  ) => {
    const key = `projects/${c.project.id}/design-versions/${uuid()}.dxf`;
    void c.storage.save(key, Buffer.from(content), 'application/dxf');
    const a = build(DesignAsset, {
      id: uuid(),
      projectId: c.project.id,
      designVersionId: version.id,
      floorId: floor.id,
      assetType: 'DRAWING_2D',
      fileKey: key,
      fileName: 'layout.dxf',
      mimeType: 'application/dxf',
      sizeBytes: String(content.length),
      uploadedById: c.lead.id,
      createdAt: c.clock.now(),
    });
    assetStore.set(a.id, a);
    return a;
  };
  /** Sản phẩm đang bán, supplier đang hợp tác (đổi qua `status`, `supplier.partnershipStatus`). */
  const addProduct = (overrides: Partial<Product> = {}) => {
    const supplierId = overrides.supplierId ?? uuid();
    const p = build(Product, {
      id: uuid(),
      supplierId,
      categoryId: uuid(),
      name: 'Sofa da',
      unit: 'cái',
      price: '15000000.00',
      status: 'ACTIVE',
      widthMm: 2000,
      depthMm: 900,
      heightMm: 800,
      supplier: build(SupplierProfile, {
        userId: supplierId,
        companyName: 'NCC Demo',
        partnershipStatus: 'ACTIVE',
      }),
      ...overrides,
    } as unknown as Partial<Product>);
    productStore.set(p.id, p);
    return p;
  };
  const addComment = (
    version: DesignVersion,
    overrides: Partial<Comment> = {},
  ) => {
    const cm = build(Comment, {
      id: uuid(),
      designVersionId: version.id,
      designElementId: null,
      floorId: null,
      parentCommentId: null,
      authorId: c.customer.id,
      content: 'Đổi màu sofa',
      pinPosition: null,
      status: 'OPEN',
      addressedInVersionId: null,
      proposedProductId: null,
      createdAt: c.clock.now(),
      ...overrides,
    });
    commentStore.set(cm.id, cm);
    return cm;
  };

  return {
    ...c,
    contract,
    milestone,
    floors,
    roomIdByFloor,
    versions,
    versionStore,
    elementStore,
    assetStore,
    productStore,
    comments,
    commentStore,
    revisions,
    revisionStore,
    drafts,
    draftStore,
    products,
    catalog,
    cad,
    events,
    designs,
    designComments,
    concepts,
    rooms,
    uploads,
    roomUploads,
    designProducts,
    layoutReopen,
    quotations,
    quotationStore,
    quotationStates,
    addQuotation,
    stageOf: (type: string) => stageOf(c.project.id, type),
    addVersion,
    addElement,
    addDrawingAsset,
    addProduct,
    addComment,
  };
}
