import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BadRequestError,
  BusinessRuleError,
  NotFoundError,
} from '../../common/errors/index.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ProductsService } from '../products/products.service.js';
import type { Project } from '../projects/entities/project.entity.js';
import { CommentsRepository } from './comments.repository.js';
import { DesignVersionsRepository } from './design-versions.repository.js';
import { DesignsService } from './designs.service.js';
import { Comment, type PinPosition } from './entities/comment.entity.js';
import { DesignElement } from './entities/design-element.entity.js';
import { DesignVersion } from './entities/design-version.entity.js';

export interface CommentThread {
  comment: Comment;
  /** Món ở version đang xem (tìm theo `(floor_id, dxf_handle)`); `null` = comment không theo món hoặc món đã bị xóa. */
  currentElement: DesignElement | null;
  /** Phòng của comment: suy từ món, hoặc từ phòng chứa điểm ghim. */
  roomId: string | null;
  replies: Comment[];
}

/** Comment nhìn từ một version, kèm nhãn version của giai đoạn (v1, v1.1…). */
export interface VersionComments {
  threads: CommentThread[];
  labels: Map<string, string>;
}

/** Món khách muốn đổi khi yêu cầu đổi báo giá (`QuotationsService.requestChanges`). */
export interface ChangeRequestPin {
  /** Lựa chọn sản phẩm của món ở bản đã duyệt (dòng báo giá trỏ tới). */
  productSelectionId: string;
  proposedProductId: string | null;
  note: string | null;
}

/** Nội dung ghim khi khách không ghi chú cho món. */
export const CHANGE_REQUEST_PIN_DEFAULT = 'Please change this item.';

export interface CreateCommentInput {
  content: string;
  /** Comment ghim: bắt buộc khi version có nhiều tầng. Comment theo món: phải trùng tầng của món (bỏ trống = tầng của món). */
  floorId?: string;
  designElementId?: string;
  pinPosition?: PinPosition;
  parentCommentId?: string;
  /** Khách đề xuất đổi mẫu (Core 5): chỉ comment gốc theo món trên bản RENDER_3D, sản phẩm đang bán cùng danh mục với món. */
  proposedProductId?: string;
}

export type CommentStatusChange =
  | { action: 'ADDRESS'; addressedInVersionId?: string }
  | { action: 'ACCEPT' }
  | { action: 'REOPEN'; reply?: string };

/**
 * Comment trên version / món (DB_CONTEXT §4.5, §6 quy tắc 14), tách khỏi `DesignsService` vì service đó vượt ~600 dòng.
 * Comment nằm ở version nó được viết; xem version mới hơn cùng giai đoạn thì hiện cả comment chưa RESOLVED của các bản trước,
 * tìm lại món theo `(floor_id, dxf_handle)`. Log trao đổi: không xóa.
 * Tầng của comment: theo món = tầng của món; ghim = tầng ghim; chung = `null`; câu trả lời = tầng của comment gốc.
 */
@Injectable()
export class DesignCommentsService {
  constructor(
    private readonly comments: CommentsRepository,
    private readonly versions: DesignVersionsRepository,
    private readonly designs: DesignsService,
    private readonly products: ProductsService,
    private readonly uow: UnitOfWork,
  ) {}

  /** Comment gốc của version + comment gốc chưa RESOLVED của các bản trước, kèm món ở version đang xem và câu trả lời. */
  async listComments(
    versionId: string,
    actor: AuthUser,
  ): Promise<VersionComments> {
    const { version } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    const roots = await this.comments.findRootsInScope({
      projectId: version.projectId,
      versionType: version.versionType,
      designVersionId: version.id,
      versionNo: version.versionNo,
    });
    const replies = await this.comments.findReplies(roots.map((c) => c.id));
    const current = await this.elementsByKey(version.id);
    return {
      threads: roots.map((comment) => {
        const element = this.elementAtVersion(comment, version.id, current);
        return {
          comment,
          currentElement: element,
          roomId: this.roomIdOf(comment, element, version),
          replies: replies.filter((r) => r.parentCommentId === comment.id),
        };
      }),
      labels: await this.designs.labelsOfStage(version),
    };
  }

  /**
   * Comment gốc (theo món / chỗ trống / chung) chỉ viết trên bản hiện tại. Trả lời (1 tầng) được trên mọi comment gốc
   * đang hiện ở version này; câu trả lời lưu ở version của comment gốc.
   * Comment theo món không gửi `pinPosition` → lấy vị trí món (để món bị xóa ở bản sau vẫn hiện theo điểm ghim + tầng).
   * `proposedProductId` (khách đề xuất đổi mẫu): chỉ CUSTOMER, comment gốc theo món trên bản RENDER_3D, sản phẩm đang bán và
   * cùng danh mục với món; Designer áp dụng qua lưu chỉnh sửa như thường.
   * @throws NotFoundError `COMMENT_NOT_FOUND`
   * @throws BusinessRuleError `VERSION_NOT_CURRENT` | `ELEMENT_NOT_IN_VERSION` | `INVALID_REPLY`
   *   | `FLOOR_MISMATCH` | `FLOOR_REQUIRED` | `FLOOR_NOT_IN_VERSION` | `FLOOR_NOT_ALLOWED` | `INVALID_PROPOSED_PRODUCT`
   */
  async createComment(
    versionId: string,
    actor: AuthUser,
    input: CreateCommentInput,
  ): Promise<VersionComments> {
    const { version, project } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    this.assertVersionNotLocked(version, project);
    if (
      input.proposedProductId !== undefined &&
      (actor.role !== 'CUSTOMER' ||
        input.parentCommentId !== undefined ||
        input.designElementId === undefined ||
        version.versionType !== 'RENDER_3D')
    ) {
      throw this.invalidProposedProduct(
        input.proposedProductId,
        'Chỉ khách hàng đề xuất đổi mẫu, trong comment gốc theo món ở bản chọn sản phẩm (RENDER_3D)',
      );
    }
    const comment: Comment = Object.assign(new Comment(), {
      authorId: actor.id,
      content: input.content,
      status: 'OPEN',
      floorId: null,
      designElementId: null,
      pinPosition: null,
      parentCommentId: null,
      addressedInVersionId: null,
      proposedProductId: null,
      systemKind: null,
    } satisfies Partial<Comment>);

    if (input.parentCommentId !== undefined) {
      const parent = await this.getCommentOrThrow(input.parentCommentId);
      this.assertCanReply(parent, version, input);
      comment.parentCommentId = parent.id;
      comment.designVersionId = parent.designVersionId;
      comment.floorId = parent.floorId;
    } else {
      await this.designs.assertCurrentVersion(version, true);
      let elementPin: PinPosition | null = null;
      if (input.designElementId !== undefined) {
        const element = await this.versions.findElementById(
          input.designElementId,
        );
        if (!element || element.designVersionId !== version.id) {
          throw new BusinessRuleError(
            'ELEMENT_NOT_IN_VERSION',
            'Món không thuộc version này',
            { designElementId: input.designElementId },
          );
        }
        if (input.floorId !== undefined && input.floorId !== element.floorId) {
          throw new BusinessRuleError(
            'FLOOR_MISMATCH',
            'Món không nằm ở tầng này',
            { designElementId: element.id, floorId: input.floorId },
          );
        }
        comment.designElementId = element.id;
        comment.floorId = element.floorId;
        elementPin = this.pinOfElement(element);
        if (input.proposedProductId !== undefined) {
          comment.proposedProductId = await this.choosableProposal(
            input.proposedProductId,
            element,
          );
        }
      } else if (input.pinPosition !== undefined) {
        comment.floorId = this.pinFloorOf(version, input.floorId);
      } else if (input.floorId !== undefined) {
        throw new BusinessRuleError(
          'FLOOR_NOT_ALLOWED',
          'Comment chung không gắn tầng; ghim một điểm hoặc chọn món để comment theo tầng',
        );
      }
      comment.designVersionId = version.id;
      comment.pinPosition = input.pinPosition
        ? { x: input.pinPosition.x, y: input.pinPosition.y }
        : elementPin;
    }
    const saved = await this.comments.save(comment);
    return this.threadOf(saved.id, version);
  }

  /**
   * Khách yêu cầu đổi báo giá kèm các món cụ thể: mỗi món thành một comment gốc OPEN của khách, ghim vào món đó ở bản
   * Lead sửa tiếp (`target`, có thể là bản chép từ `sourceVersionId`: tìm món theo `(floor_id, dxf_handle)`; không tìm
   * được thì ghim điểm tại vị trí món). Có `proposedProductId` → đề xuất đổi mẫu như comment thường (đang bán, cùng danh
   * mục). Lead thấy trong tab Comments ("Waiting for me") và số ghim trên 2D/3D, đánh dấu đã xử lý khi lưu bản mới.
   * Ghi thẳng qua repository (version đang khóa comment khi chờ duyệt); chạy trong transaction của bên gọi.
   * @throws BusinessRuleError `QUOTATION_ITEM_NOT_FOUND` | `INVALID_PROPOSED_PRODUCT`
   */
  async pinChangeRequestItems(
    sourceVersionId: string,
    target: DesignVersion,
    authorId: string,
    pins: readonly ChangeRequestPin[],
  ): Promise<void> {
    if (!pins.length) return;
    const elementOf = new Map(
      (await this.versions.findSelectionsWithProducts(sourceVersionId)).map(
        (s) => [s.id, s.designElementId],
      ),
    );
    const sourceElements = new Map(
      (await this.versions.findElements(sourceVersionId)).map((e) => [e.id, e]),
    );
    const targetByKey =
      target.id === sourceVersionId
        ? null
        : await this.elementsByKey(target.id);
    for (const pin of pins) {
      const source = sourceElements.get(
        elementOf.get(pin.productSelectionId) ?? '',
      );
      if (!source) {
        throw new BusinessRuleError(
          'QUOTATION_ITEM_NOT_FOUND',
          'Món của dòng báo giá không còn trên bản thiết kế',
          { productSelectionId: pin.productSelectionId },
        );
      }
      const key = DesignElement.keyOf(source);
      const element = targetByKey
        ? key
          ? (targetByKey.get(key) ?? null)
          : null
        : source;
      await this.comments.save(
        Object.assign(new Comment(), {
          designVersionId: target.id,
          designElementId: element?.id ?? null,
          floorId: (element ?? source).floorId,
          parentCommentId: null,
          authorId,
          content: pin.note?.trim() || CHANGE_REQUEST_PIN_DEFAULT,
          pinPosition: this.pinOfElement(element ?? source),
          status: 'OPEN',
          addressedInVersionId: null,
          proposedProductId:
            pin.proposedProductId && element
              ? await this.choosableProposal(pin.proposedProductId, element)
              : null,
          systemKind: null,
        } satisfies Partial<Comment>),
      );
    }
  }

  /**
   * Đổi trạng thái comment gốc (quy tắc 14): Designer ADDRESS (ở bản hiện tại của giai đoạn, có thể chính là bản của
   * comment; bỏ trống `addressedInVersionId` = bản hiện tại), khách ACCEPT → RESOLVED hoặc REOPEN ("Not yet", kèm câu trả lời) → OPEN.
   * `viewVersionId`: trả thread nhìn từ version đó (cùng dự án, cùng giai đoạn, không cũ hơn version của comment; kiểm
   * trước khi đổi trạng thái); bỏ trống = version của comment.
   * @throws NotFoundError `COMMENT_NOT_FOUND` | `DESIGN_VERSION_NOT_FOUND`
   * @throws BadRequestError `INVALID_VIEW_VERSION`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER` | `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `INVALID_COMMENT_STATUS_TRANSITION` | `INVALID_ADDRESSED_VERSION` | `REPLY_REQUIRED`
   */
  async changeCommentStatus(
    commentId: string,
    actor: AuthUser,
    change: CommentStatusChange,
    viewVersionId?: string,
  ): Promise<VersionComments> {
    const comment = await this.getCommentOrThrow(commentId);
    const { version, project } = await this.designs.getAccessibleDrawingVersion(
      comment.designVersionId,
      actor,
    );
    this.assertVersionNotLocked(version, project);
    const view =
      viewVersionId === undefined
        ? version
        : await this.viewVersionOf(version, viewVersionId);
    switch (change.action) {
      case 'ADDRESS': {
        this.designs.assertProjectDesigner(project, actor);
        const target = await this.addressTargetOf(
          version,
          change.addressedInVersionId,
        );
        comment.markAddressed(target.id);
        await this.comments.save(comment);
        break;
      }
      case 'ACCEPT':
        this.designs.assertProjectCustomer(project, actor);
        comment.resolve();
        await this.comments.save(comment);
        break;
      case 'REOPEN': {
        this.designs.assertProjectCustomer(project, actor);
        const reply = change.reply;
        if (reply === undefined) {
          throw new BusinessRuleError(
            'REPLY_REQUIRED',
            'Cần ghi rõ còn thiếu gì khi trả comment về (reply)',
          );
        }
        await this.uow.run(async () => {
          comment.reopen();
          await this.comments.save(comment);
          await this.comments.save(
            Object.assign(new Comment(), {
              designVersionId: comment.designVersionId,
              parentCommentId: comment.id,
              authorId: actor.id,
              content: reply,
              status: 'OPEN',
              floorId: comment.floorId,
              designElementId: null,
              pinPosition: null,
              addressedInVersionId: null,
              proposedProductId: null,
              systemKind: null,
            } satisfies Partial<Comment>),
          );
        });
        break;
      }
    }
    return this.threadOf(comment.id, view);
  }

  /**
   * Lưu bản sửa (trên web hoặc upload DXF) chỉ nhận comment gốc OPEN đang hiện ở bản đang sửa: viết ở bản đó hoặc
   * chuyển từ bản trước cùng dự án, cùng giai đoạn. `version = null` (bản đầu của giai đoạn, chưa có bản để sửa):
   * mọi id đều sai.
   * @throws BadRequestError `INVALID_ADDRESSED_COMMENTS` (kèm `invalidCommentIds`)
   */
  async assertOpenRootsVisibleAt(
    commentIds: readonly string[],
    version: DesignVersion | null,
  ): Promise<void> {
    const ids = [...new Set(commentIds)];
    const valid = new Set(
      version ? await this.openRootIdsVisibleAt(ids, version) : [],
    );
    const invalidCommentIds = ids.filter((id) => !valid.has(id));
    if (invalidCommentIds.length) {
      throw new BadRequestError(
        'INVALID_ADDRESSED_COMMENTS',
        'Chỉ đánh dấu đã xử lý được comment gốc đang OPEN hiện ở bản đang sửa',
        { invalidCommentIds },
      );
    }
  }

  /** Trong `commentIds`, các comment gốc OPEN đang hiện ở `version`. */
  async openRootIdsVisibleAt(
    commentIds: readonly string[],
    version: DesignVersion,
  ): Promise<string[]> {
    const ids = [...new Set(commentIds)];
    if (!ids.length) return [];
    return (await this.comments.findByIds(ids))
      .filter(
        (c) =>
          c.isRoot() &&
          c.status === 'OPEN' &&
          c.designVersion?.projectId === version.projectId &&
          c.designVersion.versionType === version.versionType &&
          c.designVersion.versionNo <= version.versionNo,
      )
      .map((c) => c.id);
  }

  /**
   * Designer gửi kèm khi tạo bản sửa (upload hoặc lưu trên web): đánh dấu ADDRESSED các comment gốc, "đã xử lý ở" = version mới `target`.
   * Cùng quy tắc với ADDRESS của `changeCommentStatus`; gọi trong transaction tạo version (caller đã kiểm Designer).
   * @throws NotFoundError `COMMENT_NOT_FOUND`
   * @throws BusinessRuleError `INVALID_ADDRESSED_VERSION` | `INVALID_COMMENT_STATUS_TRANSITION`
   */
  async markAddressedIn(
    commentIds: readonly string[],
    target: DesignVersion,
  ): Promise<void> {
    const ids = [...new Set(commentIds)];
    if (!ids.length) return;
    const found = await this.comments.findByIds(ids);
    const missing = ids.find((id) => !found.some((c) => c.id === id));
    if (missing) throw this.commentNotFound(missing);
    for (const comment of found) {
      if (!comment.designVersion) throw this.commentNotFound(comment.id);
      this.assertAddressableIn(comment.designVersion, target);
      comment.markAddressed(target.id);
      comment.designVersion = undefined;
    }
    await this.comments.saveAll(found);
  }

  // ---------- Private ----------

  /**
   * Version để nhìn thread sau khi đổi trạng thái: cùng dự án, cùng giai đoạn, không cũ hơn version của comment.
   * @throws BadRequestError `INVALID_VIEW_VERSION`
   */
  private async viewVersionOf(
    commentVersion: DesignVersion,
    viewVersionId: string,
  ): Promise<DesignVersion> {
    const view = await this.versions.findById(viewVersionId);
    if (
      !view ||
      view.projectId !== commentVersion.projectId ||
      view.versionType !== commentVersion.versionType ||
      view.versionNo < commentVersion.versionNo
    ) {
      throw new BadRequestError(
        'INVALID_VIEW_VERSION',
        'Version để xem phải cùng dự án, cùng giai đoạn và không cũ hơn version của comment',
        { viewVersionId },
      );
    }
    return view;
  }

  /**
   * Sản phẩm khách đề xuất cho món: đang bán và cùng danh mục với món (món không có danh mục → không đề xuất được).
   * @throws BusinessRuleError `INVALID_PROPOSED_PRODUCT`
   */
  private async choosableProposal(
    productId: string,
    element: DesignElement,
  ): Promise<string> {
    const [product] = await this.products.findChoosable({ ids: [productId] });
    if (
      !product ||
      !element.categoryId ||
      product.categoryId !== element.categoryId
    ) {
      throw this.invalidProposedProduct(
        productId,
        'Sản phẩm đề xuất phải đang bán và cùng danh mục với món',
      );
    }
    return product.id;
  }

  private invalidProposedProduct(
    productId: string,
    message: string,
  ): BusinessRuleError {
    return new BusinessRuleError('INVALID_PROPOSED_PRODUCT', message, {
      proposedProductId: productId,
    });
  }

  /** Điểm ghim mặc định của comment theo món: vị trí món (mét); món chưa có vị trí → `null`. */
  private pinOfElement(element: DesignElement): PinPosition | null {
    const position = element.position;
    return position &&
      Number.isFinite(position.x) &&
      Number.isFinite(position.y)
      ? { x: position.x, y: position.y }
      : null;
  }

  /**
   * Version ghi nhận ADDRESS: bản hiện tại (mới nhất, chưa SUPERSEDED / APPROVED) trong giai đoạn của comment, nên luôn
   * cùng dự án, cùng giai đoạn và không cũ hơn bản của comment. `requestedId` bỏ trống = bản hiện tại.
   * @throws BusinessRuleError `INVALID_ADDRESSED_VERSION`
   */
  private async addressTargetOf(
    commentVersion: DesignVersion,
    requestedId?: string,
  ): Promise<DesignVersion> {
    const latest = (
      await this.versions.findByStage(
        commentVersion.projectId,
        commentVersion.versionType,
      )
    ).at(-1);
    const current = latest?.isAwaitingReview() ? latest : null;
    if (!current || (requestedId !== undefined && requestedId !== current.id)) {
      throw new BusinessRuleError(
        'INVALID_ADDRESSED_VERSION',
        'Version đã xử lý phải là bản hiện tại của giai đoạn',
        {
          addressedInVersionId: requestedId ?? null,
          currentVersionId: current?.id ?? null,
        },
      );
    }
    return current;
  }

  /**
   * Comment viết ở `commentVersion` được đánh dấu "đã xử lý ở" `target`: cùng dự án, cùng giai đoạn, mới hơn.
   * @throws BusinessRuleError `INVALID_ADDRESSED_VERSION`
   */
  private assertAddressableIn(
    commentVersion: Pick<
      DesignVersion,
      'projectId' | 'versionType' | 'versionNo'
    >,
    target: DesignVersion,
  ): void {
    if (
      target.projectId !== commentVersion.projectId ||
      target.versionType !== commentVersion.versionType ||
      target.versionNo <= commentVersion.versionNo
    ) {
      throw this.invalidAddressedVersion(target.id);
    }
  }

  private invalidAddressedVersion(id: string): BusinessRuleError {
    return new BusinessRuleError(
      'INVALID_ADDRESSED_VERSION',
      'Version đã xử lý phải cùng dự án, cùng giai đoạn và mới hơn version của comment',
      { addressedInVersionId: id },
    );
  }

  /**
   * Tầng của comment ghim: version một tầng → tầng đó; nhiều tầng → bắt buộc `floorId` thuộc version.
   * @throws BusinessRuleError `FLOOR_REQUIRED` | `FLOOR_NOT_IN_VERSION`
   */
  private pinFloorOf(version: DesignVersion, floorId?: string): string | null {
    const floorIds = (version.sceneJson?.floors ?? []).map((f) => f.floorId);
    if (floorId === undefined) {
      if (floorIds.length > 1) {
        throw new BusinessRuleError(
          'FLOOR_REQUIRED',
          'Version có nhiều tầng: comment ghim phải chọn tầng (floorId)',
        );
      }
      return floorIds[0] ?? null;
    }
    if (!floorIds.includes(floorId)) {
      throw new BusinessRuleError(
        'FLOOR_NOT_IN_VERSION',
        'Version không có bản vẽ của tầng này',
        { designVersionId: version.id, floorId },
      );
    }
    return floorId;
  }

  /** Kèm version, món. */
  private async getCommentOrThrow(id: string): Promise<Comment> {
    const comment = await this.comments.findById(id);
    if (!comment) throw this.commentNotFound(id);
    return comment;
  }

  private commentNotFound(id: string): NotFoundError {
    return new NotFoundError('COMMENT_NOT_FOUND', 'Không tìm thấy comment', {
      commentId: id,
    });
  }

  /**
   * Khóa comment (DB_CONTEXT §6, ràng buộc "version APPROVED của giai đoạn cuối bị khóa"). Chặn comment mới, trả lời và
   * đổi trạng thái comment:
   * - bản LAYOUT_2D khi dự án không còn IN_DESIGN (mặt bằng đã duyệt: PRODUCT_SELECTION / QUOTING / COMPLETED /
   *   CANCELLED). Khách mở lại một bản 2D (`POST /design-versions/:id/layout-reopening`) đưa dự án về IN_DESIGN nên
   *   comment 2D tự mở lại;
   * - dự án QUOTING thì bản RENDER_3D đã chốt (khách góp ý báo giá qua `POST /quotations/:id/revision-requests`,
   *   không comment);
   * - dự án COMPLETED / CANCELLED thì mọi version.
   * @throws BusinessRuleError `VERSION_LOCKED`
   */
  private assertVersionNotLocked(
    version: DesignVersion,
    project: Project,
  ): void {
    if (version.versionType === 'LAYOUT_2D' && project.status !== 'IN_DESIGN') {
      throw new BusinessRuleError(
        'VERSION_LOCKED',
        'Mặt bằng đã duyệt, không comment được nữa',
        { designVersionId: version.id, projectStatus: project.status },
      );
    }
    const closed =
      project.status === 'COMPLETED' || project.status === 'CANCELLED';
    const quoting =
      project.status === 'QUOTING' && version.versionType === 'RENDER_3D';
    if (closed || quoting) {
      throw new BusinessRuleError(
        'VERSION_LOCKED',
        'Bản thiết kế đã chốt để báo giá / bàn giao, không comment được nữa',
        { designVersionId: version.id, projectStatus: project.status },
      );
    }
  }

  /**
   * Trả lời: comment gốc, cùng dự án và giai đoạn, ở version này hoặc bản trước; chỉ có nội dung.
   * @throws BusinessRuleError `INVALID_REPLY`
   */
  private assertCanReply(
    parent: Comment,
    version: DesignVersion,
    input: CreateCommentInput,
  ): void {
    const parentVersion = parent.designVersion;
    let reason: string | null = null;
    if (!parent.isRoot()) {
      reason = 'Chỉ trả lời được comment gốc (1 tầng)';
    } else if (
      !parentVersion ||
      parentVersion.projectId !== version.projectId ||
      parentVersion.versionType !== version.versionType ||
      parentVersion.versionNo > version.versionNo
    ) {
      reason = 'Comment gốc không hiện ở version này';
    } else if (
      input.designElementId !== undefined ||
      input.pinPosition !== undefined ||
      input.floorId !== undefined
    ) {
      reason =
        'Câu trả lời không gắn món, điểm ghim hay tầng (lấy theo comment gốc)';
    }
    if (reason) {
      throw new BusinessRuleError('INVALID_REPLY', reason, {
        parentCommentId: parent.id,
      });
    }
  }

  private async elementsByKey(
    versionId: string,
  ): Promise<Map<string, DesignElement>> {
    return DesignElement.indexByKey(
      await this.versions.findElements(versionId),
    );
  }

  /** Món của comment ở version đang xem: chính món đó nếu cùng version, không thì tìm theo `(floor_id, dxf_handle)`. */
  private elementAtVersion(
    comment: Comment,
    versionId: string,
    current: Map<string, DesignElement>,
  ): DesignElement | null {
    const element = comment.designElement ?? null;
    if (!element) return null;
    if (comment.designVersionId === versionId) return element;
    const key = DesignElement.keyOf(element);
    return key ? (current.get(key) ?? null) : null;
  }

  /** Phòng của comment nhìn từ `version`: theo món, không thì theo điểm ghim; comment chung → `null`. */
  private roomIdOf(
    comment: Comment,
    currentElement: DesignElement | null,
    version: DesignVersion,
  ): string | null {
    const element = currentElement ?? comment.designElement ?? null;
    if (element) return element.roomId;
    return comment.pinPosition && comment.floorId
      ? DesignVersion.roomIdAt(version.sceneJson, comment.floorId, [
          comment.pinPosition.x,
          comment.pinPosition.y,
        ])
      : null;
  }

  /** Một comment (gốc kèm các câu trả lời, hoặc một câu trả lời), nhìn từ `version`. */
  private async threadOf(
    commentId: string,
    version: DesignVersion,
  ): Promise<VersionComments> {
    const comment = await this.comments.findDetailById(commentId);
    if (!comment) throw this.commentNotFound(commentId);
    const current = await this.elementsByKey(version.id);
    const element = this.elementAtVersion(comment, version.id, current);
    return {
      threads: [
        {
          comment,
          currentElement: element,
          roomId: this.roomIdOf(comment, element, version),
          replies: comment.isRoot()
            ? await this.comments.findReplies([comment.id])
            : [],
        },
      ],
      labels: await this.designs.labelsOfStage(version),
    };
  }
}
