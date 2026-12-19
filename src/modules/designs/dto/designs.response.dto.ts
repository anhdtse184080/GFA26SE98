import type { CadScene } from '../../../common/ports/cad-files.js';
import type { Floor } from '../../apartments/entities/floor.entity.js';
import type { Product } from '../../products/entities/product.entity.js';
import type {
  CommentThread,
  VersionComments,
} from '../design-comments.service.js';
import type { RoomDraftList } from '../design-rooms.service.js';
import type {
  BudgetSummary,
  FloorQuantities,
  VersionQuantities,
} from '../design-quantities.service.js';
import type {
  SavedEdit,
  ComparedElement,
  ProductOption,
  ProductOptions,
  VersionComparison,
} from '../design-products.service.js';
import { ProductSelection } from '../entities/product-selection.entity.js';
import type {
  RevisionLimit,
  StageVersions,
  VersionDetail,
} from '../designs.service.js';
import { DesignElement as DesignElementEntity } from '../entities/design-element.entity.js';
import type {
  Comment,
  CommentKind,
  CommentStatus,
  CommentSystemKind,
  PinPosition,
} from '../entities/comment.entity.js';
import type {
  DesignElement,
  DesignElementType,
  ElementPosition,
  ProductFit,
} from '../entities/design-element.entity.js';
import type {
  DesignSourceType,
  DesignVersion,
  DesignVersionStatus,
  DesignVersionType,
  FloorSceneChange,
  RevisionType,
} from '../entities/design-version.entity.js';
import type {
  RevisionRequest,
  RevisionRequestStatus,
} from '../entities/revision-request.entity.js';
import type {
  AcceptedLayoutChange,
  DraftLastUpload,
  DraftLayoutChange,
  DraftOverride,
  DraftSelection,
  DroppedChangeKind,
  DroppedChangeReason,
  DroppedDraftChange,
  IgnoredLayoutChange,
  LayoutOp,
  RoomDraftStatus,
  RoomEditDraft,
} from '../entities/room-edit-draft.entity.js';
import type { RoomDraftUploadResult } from '../design-room-uploads.service.js';
import type {
  LayoutUploadResult,
  MemberRoomIgnoredChange,
} from '../design-uploads.service.js';
import type { ConceptDetail } from '../design-concepts.service.js';
import type {
  DesignAsset,
  DesignAssetType,
} from '../entities/design-asset.entity.js';

export class UserRefDto {
  id: string;
  fullName: string;
}

/** Tầng có bản vẽ trong version (không kèm scene). */
export class VersionFloorRefDto {
  id: string;
  /** 1 = tầng trệt; âm = tầng hầm */
  level: number;
  name: string;
  /** Chiều cao tầng (sàn đến sàn), mm: frontend cộng dồn để xếp tầng trong 3D */
  floorHeightMm: number;

  static from(floor: Floor): VersionFloorRefDto {
    return Object.assign(new VersionFloorRefDto(), {
      id: floor.id,
      level: floor.level,
      name: floor.name,
      floorHeightMm: floor.floorHeightMm,
    });
  }
}

/** Một tầng của version: thông tin tầng + scene đọc từ DXF của tầng + link tải DXF. */
export class VersionFloorDto extends VersionFloorRefDto {
  /**
   * Tường (`walls`, `wallSegments`), cửa (`openings`, kèm `wallKind` 'wall' | 'segment' | null và `wallIndex`:
   * chỉ số trong `walls` / `wallSegments`), phòng tự nhận, unitScale, wallHeight, wallThickness, cảnh báo. Mét.
   */
  scene: CadScene;
  /** API tải DXF của tầng (cần Bearer token) */
  fileUrl: string;
}

export class DesignVersionResponseDto {
  id: string;
  projectId: string;
  versionType: DesignVersionType;
  versionNo: number;
  /** Nhãn hiển thị theo giai đoạn: v1, v1.1, v2… */
  label: string;
  revisionType: RevisionType | null;
  sourceType: DesignSourceType;
  status: DesignVersionStatus;
  title: string;
  description: string | null;
  parentVersionId: string | null;
  createdBy: UserRefDto;
  submittedAt: Date | null;
  approvedAt: Date | null;
  createdAt: Date;
  /** Các tầng có bản vẽ trong version, theo `level` */
  floors: VersionFloorRefDto[];
  /**
   * true = bản chọn sản phẩm (RENDER_3D) do hệ thống tạo khi khách duyệt Layout, Lead chưa lưu lần nào: khách chưa
   * duyệt được (422 VERSION_NOT_SUBMITTED_BY_DESIGNER), frontend ẩn nút Approve ("Designer is choosing products");
   * chưa yêu cầu sửa được (cùng mã lỗi), comment vẫn viết được; lần lưu đầu của Lead luôn MINOR (`revisionType` gửi lên
   * bị bỏ qua). Bản LAYOUT_2D tạo khi khách mở lại một bản 2D luôn false (khách duyệt được ngay).
   */
  awaitingDesigner: boolean;

  /** `version` phải được tải kèm `createdBy`. `floors`: các tầng của căn (lọc theo `scene_json` của version). */
  static from(
    version: DesignVersion,
    label: string,
    floors: readonly Floor[],
    awaitingDesigner = false,
  ): DesignVersionResponseDto {
    const creator = version.createdBy;
    const inVersion = new Set(
      (version.sceneJson?.floors ?? []).map((f) => f.floorId),
    );
    if (!creator)
      throw new Error('DesignVersion must be loaded with createdBy');
    return Object.assign(new DesignVersionResponseDto(), {
      id: version.id,
      projectId: version.projectId,
      versionType: version.versionType,
      versionNo: version.versionNo,
      label,
      revisionType: version.revisionType,
      sourceType: version.sourceType,
      status: version.status,
      title: version.title,
      description: version.description,
      parentVersionId: version.parentVersionId,
      createdBy: { id: creator.id, fullName: creator.fullName },
      submittedAt: version.submittedAt,
      approvedAt: version.approvedAt,
      createdAt: version.createdAt,
      floors: floors
        .filter((f) => inVersion.has(f.id))
        .sort((a, b) => a.level - b.level)
        .map((f) => VersionFloorRefDto.from(f)),
      awaitingDesigner,
    });
  }
}

export class RevisionLimitDto {
  /** Số bản MAJOR tối đa của giai đoạn */
  limit: number;
  used: number;
  remaining: number;

  static from(limit: RevisionLimit): RevisionLimitDto {
    return Object.assign(new RevisionLimitDto(), limit);
  }
}

export class DesignVersionListResponseDto {
  /** Cũ trước */
  items: DesignVersionResponseDto[];
  revisionLimit: RevisionLimitDto;

  static from(stage: StageVersions): DesignVersionListResponseDto {
    return Object.assign(new DesignVersionListResponseDto(), {
      items: stage.versions.map((v) =>
        DesignVersionResponseDto.from(
          v,
          stage.labels.get(v.id) ?? '',
          stage.floors,
          v.id === stage.awaitingDesignerId,
        ),
      ),
      revisionLimit: RevisionLimitDto.from(stage.revisionLimit),
    });
  }
}

export class CategoryRefDto {
  id: string;
  code: string;
  name: string;
}

export class SupplierRefDto {
  /** `user_id` của supplier */
  id: string;
  companyName: string;
}

/** Sản phẩm thật đã chọn cho món (giá là snapshot lúc chọn). */
export class ElementSelectionResponseDto {
  productId: string;
  name: string;
  sku: string;
  blockCode: string;
  supplier: SupplierRefDto;
  quantity: string;
  /** VND, giá lúc chọn */
  unitPriceSnapshot: string;
  /** quantity × unitPriceSnapshot */
  lineTotal: string;
  /** API tải ảnh sản phẩm (mọi người xem được dự án); null = sản phẩm chưa có ảnh */
  thumbnailUrl: string | null;
  /** API tải model .glb (mọi người xem được dự án); null = sản phẩm chưa có model */
  model3dUrl: string | null;
  /** Kích thước sản phẩm (mm) */
  widthMm: number | null;
  depthMm: number | null;
  heightMm: number | null;
  /** Thông số sản phẩm (gồm hướng model, cao độ treo mặc định) */
  specifications: Record<string, unknown> | null;
  /**
   * Sản phẩm còn bán được (ACTIVE, supplier đang hợp tác). `false` = "Ngừng bán": duyệt bản chọn sản phẩm bị chặn
   * (422 PRODUCTS_UNAVAILABLE) tới khi Designer đổi mẫu khác.
   */
  available: boolean;

  /** `selection` phải được tải kèm `product.supplier`. */
  static from(
    elementId: string,
    selection: ProductSelection,
  ): ElementSelectionResponseDto {
    const product = selection.product;
    const supplier = product?.supplier;
    if (!product || !supplier) {
      throw new Error('ProductSelection must be loaded with product.supplier');
    }
    return Object.assign(new ElementSelectionResponseDto(), {
      productId: product.id,
      name: product.name,
      sku: product.sku,
      blockCode: product.blockCode,
      supplier: { id: supplier.userId, companyName: supplier.companyName },
      quantity: selection.quantity,
      unitPriceSnapshot: selection.unitPriceSnapshot,
      lineTotal: ProductSelection.lineTotal(selection),
      thumbnailUrl: thumbnailUrl(elementId, product),
      model3dUrl: modelUrl(elementId, product),
      widthMm: product.widthMm,
      depthMm: product.depthMm,
      heightMm: product.heightMm,
      specifications: product.specifications,
      available: product.isVisibleToBuyers(),
    });
  }
}

export class DesignElementResponseDto {
  id: string;
  /** Tầng chứa món */
  floorId: string;
  /** Phòng chứa món; null = ngoài phòng hoặc vùng chưa đặt tên (chỉ Lead sửa) */
  roomId: string | null;
  /** Mã AutoCAD của block, không đổi qua các version; null = file không có handle */
  dxfHandle: string | null;
  blockName: string;
  name: string;
  elementType: DesignElementType;
  /** null = chưa gán được danh mục */
  category: CategoryRefDto | null;
  /**
   * Model mẫu của danh mục, dùng khi món chưa chọn sản phẩm thật: `/product-categories/:id/model-3d` (cần token)
   * hoặc đường dẫn tĩnh tạm `/models/placeholders/...`; null = hình hộp
   */
  defaultModelUrl: string | null;
  /** Tâm món trên mặt bằng (mét), góc xoay (độ) */
  position: ElementPosition | null;
  widthMm: number | null;
  depthMm: number | null;
  heightMm: number | null;
  overrides: Record<string, unknown> | null;
  /** Bản RENDER_3D: CHOSEN = đã chọn sản phẩm thật; NOT_CHOSEN = chưa (kể cả món không có danh mục); bản mặt bằng: null */
  choice: 'CHOSEN' | 'NOT_CHOSEN' | null;
  selection: ElementSelectionResponseDto | null;

  /** `products`: bản RENDER_3D (có trạng thái chọn mẫu). */
  static from(
    element: DesignElement,
    products: boolean,
  ): DesignElementResponseDto {
    const category = element.category ?? null;
    const selection = element.selection ?? null;
    return Object.assign(new DesignElementResponseDto(), {
      id: element.id,
      floorId: element.floorId,
      roomId: element.roomId,
      dxfHandle: element.dxfHandle,
      blockName: element.blockName,
      name: element.name,
      elementType: element.elementType,
      category: category
        ? { id: category.id, code: category.code, name: category.name }
        : null,
      defaultModelUrl: category?.modelUrl() ?? null,
      position: element.position,
      widthMm: element.widthMm,
      depthMm: element.depthMm,
      heightMm: element.heightMm,
      overrides: element.overrides,
      choice: products
        ? DesignElementEntity.isUnchosen(element)
          ? 'NOT_CHOSEN'
          : 'CHOSEN'
        : null,
      selection: selection
        ? ElementSelectionResponseDto.from(element.id, selection)
        : null,
    });
  }
}

export class DesignVersionDetailResponseDto extends DesignVersionResponseDto {
  /** Các tầng có bản vẽ, theo `level`, kèm scene + link tải DXF của tầng */
  declare floors: VersionFloorDto[];
  /** Món của cả nhà; lọc theo `floorId` để vẽ từng tầng */
  elements: DesignElementResponseDto[];
  /** Bản RENDER_3D: tổng tạm tính các món đã chọn (VND, cả nhà); bản mặt bằng: null */
  provisionalTotal: string | null;
  /** Bản RENDER_3D: số món chưa chọn mẫu (kể cả món không có danh mục); bản mặt bằng: null */
  unchosenCount: number | null;

  static fromDetail(detail: VersionDetail): DesignVersionDetailResponseDto {
    const products = detail.version.versionType === 'RENDER_3D';
    const id = detail.version.id;
    return Object.assign(
      new DesignVersionDetailResponseDto(),
      DesignVersionResponseDto.from(
        detail.version,
        detail.label,
        detail.floors.map((f) => f.floor),
        detail.awaitingDesigner,
      ),
      {
        floors: detail.floors.map((f): VersionFloorDto =>
          Object.assign(
            new VersionFloorDto(),
            VersionFloorRefDto.from(f.floor),
            {
              scene: f.scene,
              fileUrl: `/design-versions/${id}/file?floorId=${f.floor.id}`,
            },
          ),
        ),
        elements: detail.elements.map((e) =>
          DesignElementResponseDto.from(e, products),
        ),
        provisionalTotal: detail.provisionalTotal,
        unchosenCount: detail.unchosenCount,
      },
    );
  }
}

/** Thay đổi trong file Lead upload bị bỏ qua vì nằm trong phòng đang giao cho Member (món giữ như bản trước). */
export class MemberRoomIgnoredChangeDto implements MemberRoomIgnoredChange {
  floorId: string;
  roomId: string;
  roomName: string;
  /** `user_id` của Member phụ trách phòng */
  memberId: string;
  memberName: string;
  /** Thao tác trong file Lead: ADD (thêm món), MOVE (dời / xoay / đổi block), DELETE (xóa món) */
  op: 'ADD' | 'MOVE' | 'DELETE';
  /** Handle trong file Lead (DELETE: handle món bị xóa) */
  handle: string | null;
  blockName: string;
  /** Luôn ROOM_ASSIGNED_TO_MEMBER */
  reason: 'ROOM_ASSIGNED_TO_MEMBER';
}

/** Kết quả Lead upload DXF: chi tiết version mới + phần bị bỏ qua ở phòng của Member. */
export class LayoutUploadResponseDto extends DesignVersionDetailResponseDto {
  /** Thay đổi ở phòng đang giao cho Member, không áp vào version mới; rỗng khi không có */
  ignoredChanges: MemberRoomIgnoredChangeDto[];
  /** Nháp phòng (`roomDraftIds`) đã gộp vào version mới và bị xóa; rỗng khi không gửi */
  mergedDraftIds: string[];
  /** Kết quả áp nháp lên file (handle mới của món thêm, thay đổi không áp được); không gửi `roomDraftIds` → null */
  layoutMerge: LayoutMergeResponseDto | null;

  static fromUpload(result: LayoutUploadResult): LayoutUploadResponseDto {
    return Object.assign(
      new LayoutUploadResponseDto(),
      DesignVersionDetailResponseDto.fromDetail(result),
      {
        ignoredChanges: result.ignoredChanges,
        mergedDraftIds: result.mergedDraftIds,
        layoutMerge: result.layoutMerge,
      },
    );
  }
}

export class LayoutMergeHandleDto {
  draftId: string;
  /** Handle trong file Member upload */
  fromHandle: string | null;
  /** Handle mới trong file DXF tổng */
  handle: string;
}

export class LayoutMergeSkippedDto {
  draftId: string;
  op: LayoutOp;
  handle: string | null;
  blockName: string;
  /** BLOCK_NOT_IN_BASE | HANDLE_NOT_FOUND */
  reason: string;
}

export class LayoutMergeResponseDto {
  addedHandles: LayoutMergeHandleDto[];
  skipped: LayoutMergeSkippedDto[];
}

export class SavedEditResponseDto extends DesignVersionDetailResponseDto {
  /** Phòng "Choose all remaining" đã bỏ qua vì đang giao cho Member; rỗng nếu không bỏ qua phòng nào */
  skippedRoomIds: string[];
  /** Gộp nháp có thay đổi vị trí (version UPLOAD; Minor / Major do Lead chọn); không có → null */
  layoutMerge: LayoutMergeResponseDto | null;

  static fromSaved(saved: SavedEdit): SavedEditResponseDto {
    return Object.assign(
      new SavedEditResponseDto(),
      DesignVersionDetailResponseDto.fromDetail(saved),
      { skippedRoomIds: saved.skippedRoomIds, layoutMerge: saved.layoutMerge },
    );
  }
}

export class RoomDraftUploadSummaryDto {
  roomId: string;
  roomName: string;
  /** Số thay đổi trong nháp (vị trí + đổi mẫu + thuộc tính) */
  changeCount: number;
  status: RoomDraftStatus;
}

export class RoomDraftUploadResponseDto {
  /** Thay đổi đồ đã nhận vào nháp */
  accepted: AcceptedLayoutChange[];
  /** Phần bị bỏ qua: OUTSIDE_ASSIGNED_ROOMS | MOVED_OUT_OF_ROOM | BLOCK_NOT_IN_BASE | UNKNOWN_ROOM | STRUCTURE_LEAD_ONLY */
  ignored: IgnoredLayoutChange[];
  /** Nháp vừa cập nhật; rỗng khi không nhận được thay đổi nào */
  drafts: RoomDraftUploadSummaryDto[];

  static from(result: RoomDraftUploadResult): RoomDraftUploadResponseDto {
    return Object.assign(new RoomDraftUploadResponseDto(), result);
  }
}

export class ProductOptionResponseDto {
  id: string;
  name: string;
  sku: string;
  blockCode: string;
  brand: string | null;
  supplier: SupplierRefDto;
  /** VND, giá hiện tại */
  price: string;
  widthMm: number | null;
  depthMm: number | null;
  heightMm: number | null;
  /** API tải ảnh sản phẩm theo quyền dự án; null = chưa có ảnh */
  thumbnailUrl: string | null;
  /** API tải model .glb theo quyền dự án; null = chưa có model */
  model3dUrl: string | null;
  /** Thông số sản phẩm (gồm hướng model, cao độ treo mặc định) */
  specifications: Record<string, unknown> | null;
  /** So với chỗ của món: FITS / TOO_LONG / TOO_DEEP / TOO_TALL / UNKNOWN */
  fit: ProductFit;
  /** Đang là mẫu được chọn cho món */
  current: boolean;

  static from(
    elementId: string,
    option: ProductOption,
  ): ProductOptionResponseDto {
    const { product } = option;
    const supplier = product.supplier;
    if (!supplier) throw new Error('Product must be loaded with supplier');
    return Object.assign(new ProductOptionResponseDto(), {
      id: product.id,
      name: product.name,
      sku: product.sku,
      blockCode: product.blockCode,
      brand: product.brand,
      supplier: { id: supplier.userId, companyName: supplier.companyName },
      price: product.price,
      widthMm: product.widthMm,
      depthMm: product.depthMm,
      heightMm: product.heightMm,
      thumbnailUrl: thumbnailUrl(elementId, product),
      model3dUrl: modelUrl(elementId, product),
      specifications: product.specifications,
      fit: option.fit,
      current: option.current,
    });
  }
}

export class ProductOptionPageResponseDto {
  elementId: string;
  /** Rẻ trước */
  items: ProductOptionResponseDto[];
  page: number;
  limit: number;
  total: number;

  static from(options: ProductOptions): ProductOptionPageResponseDto {
    return Object.assign(new ProductOptionPageResponseDto(), {
      elementId: options.elementId,
      items: options.items.map((o) =>
        ProductOptionResponseDto.from(options.elementId, o),
      ),
      page: options.page,
      limit: options.limit,
      total: options.total,
    });
  }
}

export class ComparedElementDto {
  id: string;
  floorId: string;
  dxfHandle: string | null;
  blockName: string;
  name: string;
  position: ElementPosition | null;
  overrides: Record<string, unknown> | null;
  /** Sản phẩm đang chọn (RENDER_3D) */
  productId: string | null;
}

export class ElementMoveDto {
  from: ComparedElementDto;
  to: ComparedElementDto;
  /** Mét */
  dx: number;
  dy: number;
  distance: number;
  /** Độ, (-180, 180] */
  rotationDeg: number;
}

export class ElementChangeDto {
  from: ComparedElementDto;
  to: ComparedElementDto;
}

export class VersionRefDto {
  id: string;
  label: string;
  versionNo: number;
}

export class VersionComparisonResponseDto {
  versionType: DesignVersionType;
  from: VersionRefDto;
  to: VersionRefDto;
  added: ComparedElementDto[];
  removed: ComparedElementDto[];
  /** Đổi vị trí (> 1 mm) hoặc góc xoay (> 0.5°) */
  moved: ElementMoveDto[];
  /** Đổi block trong DXF hoặc đổi sản phẩm đã chọn */
  replaced: ElementChangeDto[];
  overridesChanged: ElementChangeDto[];
  /** Món không có handle, không ghép được */
  unmatched: ComparedElementDto[];
  /** Có tầng nào đổi tường / cửa (trong phạm vi `floorId` nếu có lọc) */
  wallsChanged: boolean;
  openingsChanged: boolean;
  /** Tường / cửa đổi theo từng tầng */
  sceneChanges: FloorSceneChange[];
  /** RENDER_3D: tổng tạm tính 2 bản (cả nhà) và chênh lệch (to − from); mặt bằng: null */
  totals: { from: string; to: string; delta: string } | null;

  static from(c: VersionComparison): VersionComparisonResponseDto {
    const ref = (v: { version: DesignVersion; label: string }) => ({
      id: v.version.id,
      label: v.label,
      versionNo: v.version.versionNo,
    });
    const change = (x: { from: ComparedElement; to: ComparedElement }) => ({
      from: comparedRef(x.from),
      to: comparedRef(x.to),
    });
    return Object.assign(new VersionComparisonResponseDto(), {
      versionType: c.from.version.versionType,
      from: ref(c.from),
      to: ref(c.to),
      added: c.elements.added.map(comparedRef),
      removed: c.elements.removed.map(comparedRef),
      moved: c.elements.moved.map((m) => ({
        ...change(m),
        dx: m.dx,
        dy: m.dy,
        distance: m.distance,
        rotationDeg: m.rotationDeg,
      })),
      replaced: c.elements.replaced.map(change),
      overridesChanged: c.elements.overridesChanged.map(change),
      unmatched: c.elements.unmatched.map(comparedRef),
      wallsChanged: c.wallsChanged,
      openingsChanged: c.openingsChanged,
      sceneChanges: c.sceneChanges,
      totals: c.totals,
    });
  }
}

export class ElementRefDto {
  id: string;
  floorId: string;
  dxfHandle: string | null;
  blockName: string;
  name: string;
}

export class CommentAuthorDto {
  id: string;
  fullName: string;
  role: string;
}

export class CommentReplyDto {
  id: string;
  designVersionId: string;
  content: string;
  author: CommentAuthorDto;
  createdAt: Date;

  /** `comment` phải được tải kèm `author.role`. */
  static from(comment: Comment): CommentReplyDto {
    const author = comment.author;
    if (!author?.role)
      throw new Error('Comment must be loaded with author.role');
    return Object.assign(new CommentReplyDto(), {
      id: comment.id,
      designVersionId: comment.designVersionId,
      content: comment.content,
      author: {
        id: author.id,
        fullName: author.fullName,
        role: author.role.code,
      },
      createdAt: comment.createdAt,
    });
  }
}

export class ProposedProductDto {
  id: string;
  name: string;
  /** VND, giá hiện tại (so với món đang chọn để hiện chênh lệch) */
  price: string;
  supplier: SupplierRefDto;
  /** API tải ảnh theo quyền dự án; null = chưa có ảnh hoặc sản phẩm đã ngừng bán */
  thumbnailUrl: string | null;
  /** false = sản phẩm đã ngừng bán hoặc supplier ngừng hợp tác */
  available: boolean;
}

export class CommentResponseDto extends CommentReplyDto {
  /** Nhãn version comment được viết (v1, v1.1…) */
  versionLabel: string;
  /** ELEMENT = theo món, POINT = chỗ trống, GENERAL = chung (suy ra từ dữ liệu) */
  kind: CommentKind;
  /** Chỉ comment gốc có trạng thái; câu trả lời là null */
  status: CommentStatus | null;
  /**
   * Comment gốc do hệ thống ghi: `REOPEN_REASON` = lý do khách mở lại bản mặt bằng (RESOLVED, chỉ để đọc, không chặn
   * duyệt). Comment người dùng viết và câu trả lời = null.
   */
  systemKind: CommentSystemKind | null;
  /** Tầng của comment: theo món = tầng của món, ghim = tầng ghim; comment chung = null */
  floorId: string | null;
  /** Phòng của comment (suy từ món, hoặc phòng chứa điểm ghim); comment chung = null */
  roomId: string | null;
  /** Điểm ghim (mét) */
  pinPosition: PinPosition | null;
  /** Món lúc viết comment */
  element: ElementRefDto | null;
  /** Món đó ở version đang xem (tìm theo floorId + dxfHandle); null = không theo món hoặc món đã bị xóa (dùng pinPosition) */
  currentElement: ElementRefDto | null;
  addressedInVersionId: string | null;
  /** Khách đề xuất đổi sang mẫu này (comment theo món ở bản RENDER_3D); null = không đề xuất */
  proposedProduct: ProposedProductDto | null;
  replies: CommentReplyDto[];

  static fromThread(
    thread: CommentThread,
    labels: Map<string, string>,
  ): CommentResponseDto {
    const { comment } = thread;
    return Object.assign(
      new CommentResponseDto(),
      CommentReplyDto.from(comment),
      {
        versionLabel: labels.get(comment.designVersionId) ?? '',
        kind: comment.kind,
        status: comment.isRoot() ? comment.status : null,
        systemKind: comment.isRoot() ? (comment.systemKind ?? null) : null,
        floorId: comment.floorId,
        roomId: thread.roomId,
        pinPosition: comment.pinPosition,
        element: elementRef(comment.designElement ?? null),
        currentElement: elementRef(thread.currentElement),
        addressedInVersionId: comment.addressedInVersionId,
        proposedProduct: proposedProductOf(comment),
        replies: thread.replies.map((r) => CommentReplyDto.from(r)),
      },
    );
  }
}

export class CommentListResponseDto {
  /** Comment gốc của version + comment chưa RESOLVED của các bản trước (+ comment RESOLVED được xử lý ở version này), cũ trước */
  items: CommentResponseDto[];

  static from(list: VersionComments): CommentListResponseDto {
    return Object.assign(new CommentListResponseDto(), {
      items: list.threads.map((t) =>
        CommentResponseDto.fromThread(t, list.labels),
      ),
    });
  }
}

export class RoomDraftResponseDto {
  id: string;
  designVersionId: string;
  roomId: string;
  roomName: string;
  designerId: string;
  designerName: string;
  status: RoomDraftStatus;
  selections: DraftSelection[];
  overrides: DraftOverride[];
  /** Comment Member cho là đã xử lý: gợi ý để Lead tick sẵn */
  addressedCommentIds: string[];
  /** Thay đổi bị bỏ khi nháp chuyển sang version mới; xóa ở lần lưu nháp kế tiếp */
  droppedChanges: DroppedDraftChange[];
  /** Thêm / xóa / dời đồ từ file DXF Member upload (v12) */
  layoutChanges: DraftLayoutChange[];
  /** Lần upload DXF gần nhất; null = chưa upload */
  lastUpload: DraftLastUpload | null;
  /** Có file DXF gốc để tải lại (`GET …/room-drafts/:roomId/upload-file`) */
  hasSourceFile: boolean;
  updatedAt: Date;

  /** `draft` phải được tải kèm `room`, `designer.user`. */
  static from(draft: RoomEditDraft): RoomDraftResponseDto {
    const user = draft.designer?.user;
    if (!draft.room || !user) {
      throw new Error(
        'RoomEditDraft must be loaded with room and designer.user',
      );
    }
    return Object.assign(new RoomDraftResponseDto(), {
      id: draft.id,
      designVersionId: draft.designVersionId,
      roomId: draft.roomId,
      roomName: draft.room.name,
      designerId: draft.designerId,
      designerName: user.fullName,
      status: draft.status,
      selections: draft.changes.selections,
      overrides: draft.changes.overrides,
      addressedCommentIds: draft.changes.addressedCommentIds,
      droppedChanges: draft.changes.droppedChanges,
      layoutChanges: draft.layoutChanges,
      lastUpload: draft.changes.lastUpload ?? null,
      hasSourceFile: !!draft.sourceFileKey,
      updatedAt: draft.updatedAt,
    });
  }
}

/** Sản phẩm trong một thay đổi của nháp. */
export class RoomDraftProductDto {
  id: string;
  name: string;
  /** VND, giá hiện tại */
  price: string;
  /** API tải ảnh sản phẩm; null = chưa có ảnh hoặc sản phẩm đã ngừng bán (không còn tải được) */
  thumbnailUrl: string | null;
  /** false = sản phẩm đã ngừng bán hoặc supplier ngừng hợp tác: vẫn hiển thị nhưng không gộp được */
  available: boolean;
}

export class RoomDraftSelectionDto {
  elementId: string;
  productId: string;
  /** Sản phẩm của món lúc bắt đầu sửa; null = chưa chọn */
  baseProductId: string | null;
  /** Sản phẩm muốn đổi sang; null = không còn trong catalog */
  product: RoomDraftProductDto | null;
}

export class RoomDraftDroppedChangeDto {
  /** SELECTION = đổi sản phẩm, OVERRIDES = chỉnh thuộc tính */
  kind: DroppedChangeKind;
  /** Id món ở version cũ */
  elementId: string;
  floorId: string;
  dxfHandle: string | null;
  productId: string | null;
  baseProductId: string | null;
  currentProductId: string | null;
  /** PRODUCT_CHANGED | ELEMENT_REMOVED | ROOM_CHANGED */
  reason: DroppedChangeReason;
  /** Sản phẩm của thay đổi bị bỏ; null với `kind = OVERRIDES` */
  product: RoomDraftProductDto | null;
}

/** Một nháp trong `GET room-drafts`: thay đổi kèm thông tin sản phẩm. */
export class RoomDraftListItemResponseDto extends RoomDraftResponseDto {
  declare selections: RoomDraftSelectionDto[];
  declare droppedChanges: RoomDraftDroppedChangeDto[];
}

export class RoomDraftListResponseDto {
  items: RoomDraftListItemResponseDto[];

  static from({ drafts, products }: RoomDraftList): RoomDraftListResponseDto {
    const productOf = (id: string | null): RoomDraftProductDto | null => {
      const product = id ? products.get(id) : undefined;
      if (!product) return null;
      const available = product.isVisibleToBuyers();
      return {
        id: product.id,
        name: product.name,
        price: product.price,
        thumbnailUrl:
          available && product.thumbnailKey
            ? `/products/${product.id}/thumbnail`
            : null,
        available,
      };
    };
    return Object.assign(new RoomDraftListResponseDto(), {
      items: drafts.map((draft) => {
        const base = RoomDraftResponseDto.from(draft);
        return Object.assign(new RoomDraftListItemResponseDto(), base, {
          selections: base.selections.map((s) => ({
            ...s,
            product: productOf(s.productId),
          })),
          droppedChanges: base.droppedChanges.map((c) => ({
            ...c,
            product: productOf(c.productId),
          })),
        });
      }),
    });
  }
}

export class RevisionRequestResponseDto {
  id: string;
  designVersionId: string;
  requestedById: string;
  content: string;
  status: RevisionRequestStatus;
  resolvedInVersionId: string | null;
  createdAt: Date;
  resolvedAt: Date | null;

  static from(request: RevisionRequest): RevisionRequestResponseDto {
    return Object.assign(new RevisionRequestResponseDto(), {
      id: request.id,
      designVersionId: request.designVersionId,
      requestedById: request.requestedById,
      content: request.content,
      status: request.status,
      resolvedInVersionId: request.resolvedInVersionId,
      createdAt: request.createdAt,
      resolvedAt: request.resolvedAt,
    });
  }
}

function elementRef(element: DesignElement | null): ElementRefDto | null {
  return element
    ? {
        id: element.id,
        floorId: element.floorId,
        dxfHandle: element.dxfHandle,
        blockName: element.blockName,
        name: element.name,
      }
    : null;
}

/** API tải model 3D của sản phẩm cho món, quyền theo dự án (không theo role của products). */
function modelUrl(elementId: string, product: Product): string | null {
  return product.model3dKey
    ? `/design-elements/${elementId}/model-3d?productId=${product.id}`
    : null;
}

/** Sản phẩm khách đề xuất (`comment` phải được tải kèm `proposedProduct.supplier`). */
function proposedProductOf(comment: Comment): ProposedProductDto | null {
  const product = comment.proposedProduct;
  const supplier = product?.supplier;
  if (!product || !supplier || !comment.designElementId) return null;
  const available = product.isVisibleToBuyers();
  return {
    id: product.id,
    name: product.name,
    price: product.price,
    supplier: { id: supplier.userId, companyName: supplier.companyName },
    thumbnailUrl: available
      ? thumbnailUrl(comment.designElementId, product)
      : null,
    available,
  };
}

/** API tải ảnh sản phẩm cho món, quyền theo dự án (route `/products/:id/thumbnail` không cho Customer). */
function thumbnailUrl(elementId: string, product: Product): string | null {
  return product.thumbnailKey
    ? `/design-elements/${elementId}/thumbnail?productId=${product.id}`
    : null;
}

function comparedRef(e: ComparedElement): ComparedElementDto {
  return {
    id: e.id,
    floorId: e.floorId,
    dxfHandle: e.dxfHandle,
    blockName: e.blockName,
    name: e.name,
    position: e.position,
    overrides: e.overrides,
    productId: e.productId,
  };
}

export class ConceptImageResponseDto {
  id: string;
  assetType: DesignAssetType;
  fileName: string;
  mimeType: string;
  /** byte, dạng string (BIGINT) */
  sizeBytes: string;
  /** Đường dẫn tải (kèm access token) */
  url: string;
  createdAt: Date;

  static from(a: DesignAsset): ConceptImageResponseDto {
    return Object.assign(new ConceptImageResponseDto(), {
      id: a.id,
      assetType: a.assetType,
      fileName: a.fileName,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      url: `/design-assets/${a.id}/file`,
      createdAt: a.createdAt,
    });
  }
}

/** Concept (version `CONCEPT`): khách thấy SUBMITTED / APPROVED; concept SUBMITTED không được chọn hiện "Không chọn". */
export class ConceptResponseDto {
  id: string;
  projectId: string;
  versionNo: number;
  title: string;
  description: string | null;
  status: DesignVersionStatus;
  createdBy: UserRefDto | null;
  createdAt: Date;
  submittedAt: Date | null;
  approvedAt: Date | null;
  images: ConceptImageResponseDto[];

  static from(d: ConceptDetail): ConceptResponseDto {
    const v = d.version;
    return Object.assign(new ConceptResponseDto(), {
      id: v.id,
      projectId: v.projectId,
      versionNo: v.versionNo,
      title: v.title,
      description: v.description,
      status: v.status,
      createdBy: v.createdBy
        ? { id: v.createdBy.id, fullName: v.createdBy.fullName }
        : null,
      createdAt: v.createdAt,
      submittedAt: v.submittedAt,
      approvedAt: v.approvedAt,
      images: d.images.map((a) => ConceptImageResponseDto.from(a)),
    });
  }
}

/** v24: bảng khối lượng & dự toán của bản vẽ (`GET /design-versions/:id/quantities`). Tiền là chuỗi VND 2 chữ số. */
export class VersionQuantitiesResponseDto {
  version: {
    id: string;
    label: string;
    versionNo: number;
    versionType: DesignVersionType;
  };
  project: { id: string; code: string };
  /** Chiều cao giả định của cửa đi / cửa sổ (mét) khi trừ diện tích tường */
  assumptions: { doorHeight: number; windowHeight: number };
  /** `state`: WITHIN (< 90% hạn mức) | NEAR (≥ 90%) | OVER (vượt hạn mức) */
  budget: BudgetSummary;
  /** Theo nhóm dự toán: đã chọn + ước tính, chưa gồm phí thiết kế */
  costBreakdown: Record<string, string>;
  totals: {
    floorArea: number;
    wallArea: number;
    itemCount: number;
    chosenCount: number;
  };
  /** Tầng → phòng → món; `priceSource`: SELECTED (giá chốt) | ESTIMATE (giá trung vị danh mục) | NONE */
  floors: FloorQuantities[];

  static from(q: VersionQuantities): VersionQuantitiesResponseDto {
    return Object.assign(new VersionQuantitiesResponseDto(), {
      version: {
        id: q.version.id,
        label: q.label,
        versionNo: q.version.versionNo,
        versionType: q.version.versionType,
      },
      project: { id: q.project.id, code: q.project.code },
      assumptions: q.assumptions,
      budget: q.budget,
      costBreakdown: q.costBreakdown,
      totals: q.totals,
      floors: q.floors,
    });
  }
}
