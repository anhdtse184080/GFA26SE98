import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BadRequestError,
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/index.js';
import {
  formatVnd,
  type MailContent,
} from '../../common/mail-templates/mail-layout.js';
import {
  quotationResponseEmail,
  quotationSentEmail,
} from '../../common/mail-templates/quotation.template.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import { MAILER, type Mailer } from '../../common/ports/mailer.js';
import {
  QUOTATION_PDF_RENDERER,
  type QuotationPdfRenderer,
} from '../../common/ports/quotation-pdf-renderer.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import type { CostCategory } from '../catalog/entities/product-category.entity.js';
import { ContractsService } from '../contracts/contracts.service.js';
import {
  type ChangeRequestPin,
  DesignCommentsService,
} from '../designs/design-comments.service.js';
import { DesignsService } from '../designs/designs.service.js';
import {
  RENDER_APPROVED_EVENT,
  type RenderApprovedEvent,
} from '../designs/entities/design-version.entity.js';
import type { ProductUnit } from '../products/entities/product.entity.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectNotificationsService } from '../projects/project-notifications.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import type {
  QuotationChangeItemDto,
  QuotationFileFormat,
} from './dto/quotations.dto.js';
import { QuotationItem } from './entities/quotation-item.entity.js';
import {
  COST_BREAKDOWN_KEYS,
  type CostBreakdown,
  type CostBreakdownKey,
  DEFAULT_QUOTATION_VALID_DAYS,
  Quotation,
  type QuotationStatus,
} from './entities/quotation.entity.js';
import { QuotationsRepository } from './quotations.repository.js';

/** Giờ Việt Nam (UTC+7) cho ngày lập / hạn hiệu lực. */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const GROUP_LABELS: Record<CostBreakdownKey, string> = {
  FURNITURE: 'Nội thất',
  FINISHING: 'Vật liệu hoàn thiện',
  LIGHTING: 'Chiếu sáng',
  DECOR: 'Trang trí',
  DESIGN_FEE: 'Phí thiết kế',
  OTHER: 'Khác',
};

const UNIT_LABELS: Record<ProductUnit, string> = {
  PIECE: 'cái',
  SET: 'bộ',
  M2: 'm²',
  M: 'm',
  LITER: 'lít',
  KG: 'kg',
};

export interface QuotationDetail {
  quotation: Quotation;
  /** Kèm nhà cung cấp, xếp theo nhóm rồi tên. */
  items: QuotationItem[];
  /** `budget_max × (1 + tolerance/100)`, string 2 chữ số thập phân. */
  budgetLimit: string;
  /** Số lần khách đã yêu cầu đổi báo giá trong vòng 3D hiện tại (`changeRequestUsage`). */
  changeRequestsUsed: number;
  /** Giới hạn yêu cầu đổi báo giá mỗi vòng 3D (= `contracts.max_revisions_per_stage`). */
  changeRequestLimit: number;
}

/** Lượt khách yêu cầu đổi báo giá trong vòng 3D hiện tại so với giới hạn. */
interface ChangeRequestUsage {
  used: number;
  limit: number;
}

export interface QuotationFile {
  data: Buffer;
  contentType: string;
  fileName: string;
}

/**
 * Báo giá tổng / BOM (Core 5, DB_CONTEXT §4.6, §6 quy tắc 9, 10, 13):
 * - Tạo DRAFT tự động khi khách duyệt bản RENDER_3D (event `design.render-approved`, cùng transaction duyệt):
 *   mỗi `product_selections` → 1 dòng (giá = `unit_price_snapshot`), phí thiết kế = `contracts.total_design_fee`,
 *   `within_budget = total_amount ≤ budget_max × (1 + tolerance/100)`.
 * - Staff phụ trách / Admin đặt hạn hiệu lực rồi gửi; khách chấp nhận, hoặc yêu cầu đổi (bản RENDER_3D mở lại,
 *   dự án về PRODUCT_SELECTION; lần duyệt sau tạo báo giá `revision_no + 1`).
 * - Xem: ai xem được dự án (Customer chỉ bản đã gửi); Supplier không có route.
 */
@Injectable()
export class QuotationsService {
  private readonly logger = new Logger(QuotationsService.name);

  constructor(
    private readonly quotations: QuotationsRepository,
    private readonly designs: DesignsService,
    private readonly contracts: ContractsService,
    private readonly projects: ProjectsService,
    private readonly users: UsersService,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(QUOTATION_PDF_RENDERER) private readonly pdf: QuotationPdfRenderer,
    private readonly notifications: ProjectNotificationsService,
    private readonly designComments: DesignCommentsService,
  ) {}

  // ---------- Tạo (trong transaction duyệt Products) ----------

  /**
   * Báo giá DRAFT cho bản RENDER_3D vừa được duyệt. Chạy trong transaction duyệt (emitAsync); lỗi → rollback duyệt.
   * `suppressErrors: false` bắt buộc (mặc định thư viện nuốt lỗi). Không dùng `async: true`: eventemitter2 sẽ gọi
   * listener qua setImmediate và `emitAsync` không chờ.
   */
  @OnEvent(RENDER_APPROVED_EVENT, { suppressErrors: false })
  async createFromApprovedVersion(event: RenderApprovedEvent): Promise<void> {
    const project = await this.projects.getProjectOrThrow(event.projectId);
    const selections = await this.designs.findQuotableSelections(
      event.versionId,
    );
    const terms = await this.contracts.findTermsByProject(project.id);
    if (!terms) {
      this.logger.warn(
        `Dự án ${project.code} chưa có hợp đồng: phí thiết kế trong báo giá = 0`,
      );
    }

    const breakdown = new Map<CostBreakdownKey, Decimal>(
      COST_BREAKDOWN_KEYS.map((k) => [k, new Decimal(0)]),
    );
    const items = selections.map((s) => {
      const costCategory: CostCategory = s.costCategory ?? 'OTHER';
      const lineTotal = new Decimal(s.unitPriceSnapshot)
        .times(s.quantity)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      breakdown.set(costCategory, breakdown.get(costCategory)!.plus(lineTotal));
      return Object.assign(new QuotationItem(), {
        productSelectionId: s.selectionId,
        productId: s.productId,
        supplierId: s.supplierId,
        productNameSnapshot: s.productName,
        costCategory,
        unit: s.unit,
        quantity: s.quantity,
        unitPrice: s.unitPriceSnapshot,
        lineTotal: lineTotal.toFixed(2),
      } satisfies Partial<QuotationItem>);
    });
    const subtotal = items.reduce(
      (sum, i) => sum.plus(i.lineTotal),
      new Decimal(0),
    );
    const designFee = new Decimal(terms?.totalDesignFee ?? 0);
    breakdown.set('DESIGN_FEE', designFee);
    const total = subtotal.plus(designFee);
    const revisionNo =
      (await this.quotations.maxRevisionNoByProject(project.id)) + 1;

    await this.quotations.create(
      Object.assign(new Quotation(), {
        designVersionId: event.versionId,
        quotationNo: `Q-${project.code}-${revisionNo}`,
        revisionNo,
        productsSubtotal: subtotal.toFixed(2),
        designFee: designFee.toFixed(2),
        totalAmount: total.toFixed(2),
        costBreakdown: Object.fromEntries(
          [...breakdown].map(([k, v]) => [k, v.toFixed(2)]),
        ) as CostBreakdown,
        budgetMinSnapshot: project.budgetMin,
        budgetMaxSnapshot: project.budgetMax,
        tolerancePercentSnapshot: project.budgetTolerancePercent,
        withinBudget: total.lte(this.budgetLimit(project)),
        status: 'DRAFT',
        validUntil: null,
        pdfUrl: null,
        createdById: event.actorId,
        acceptedAt: null,
        items,
      } satisfies Partial<Quotation>),
    );
  }

  // ---------- Đọc ----------

  /** Báo giá của dự án, `revision_no` giảm dần; Customer không thấy bản DRAFT. @throws NotFoundError `PROJECT_NOT_FOUND` */
  async list(projectId: string, actor: AuthUser): Promise<Quotation[]> {
    const project = await this.projects.getAccessibleProject(projectId, actor);
    return this.quotations.attachCancelReasons(
      await this.quotations.listByProject(
        project.id,
        actor.role === 'CUSTOMER' ? ['DRAFT'] : [],
      ),
    );
  }

  /** @throws NotFoundError `QUOTATION_NOT_FOUND` */
  async getDetail(id: string, actor: AuthUser): Promise<QuotationDetail> {
    const { quotation } = await this.getViewable(id, actor);
    return this.detailOf(quotation);
  }

  /** Quotation `ACCEPTED` là một điều kiện để dự án COMPLETED (quy tắc 13, phần bàn giao dùng). */
  hasAcceptedQuotation(projectId: string): Promise<boolean> {
    return this.quotations.existsAcceptedByProject(projectId);
  }

  /**
   * BOM dạng CSV (UTF-8 BOM) hoặc PDF, sinh lúc tải (không lưu `pdf_url`). Khách chỉ tải được khi dự án COMPLETED
   * (đã trả đợt cuối); trước đó khách xem báo giá trên hệ thống.
   * @throws NotFoundError `QUOTATION_NOT_FOUND` · ForbiddenError `QUOTATION_DOWNLOAD_LOCKED`
   */
  async downloadFile(
    id: string,
    format: QuotationFileFormat,
    actor: AuthUser,
  ): Promise<QuotationFile> {
    const { quotation, project } = await this.getViewable(id, actor);
    if (actor.role === 'CUSTOMER' && project.status !== 'COMPLETED') {
      throw new ForbiddenError(
        'QUOTATION_DOWNLOAD_LOCKED',
        'Khách hàng tải được file báo giá sau khi thanh toán đợt cuối',
        { projectStatus: project.status },
      );
    }
    const items = await this.quotations.findItems(quotation.id);
    if (format === 'csv') {
      return {
        data: this.renderCsv(quotation, items),
        contentType: 'text/csv; charset=utf-8',
        fileName: `${quotation.quotationNo}.csv`,
      };
    }
    const customer = await this.users.findById(project.customerId);
    const data = await this.pdf.render({
      quotationNo: quotation.quotationNo,
      projectCode: project.code,
      projectTitle: project.title,
      customerName: customer?.fullName ?? '',
      createdDate: this.toVnDate(quotation.createdAt),
      validUntil: quotation.validUntil,
      status: quotation.status,
      lines: items.map((i) => ({
        group: GROUP_LABELS[i.costCategory],
        name: i.productNameSnapshot,
        supplier: i.supplier?.companyName ?? '',
        unit: UNIT_LABELS[i.unit],
        quantity: this.formatQuantity(i.quantity),
        unitPrice: formatVnd(i.unitPrice),
        lineTotal: formatVnd(i.lineTotal),
      })),
      breakdown: COST_BREAKDOWN_KEYS.map((k) => ({
        label: GROUP_LABELS[k],
        amount: formatVnd(quotation.costBreakdown[k] ?? '0.00'),
      })),
      productsSubtotal: formatVnd(quotation.productsSubtotal),
      designFee: formatVnd(quotation.designFee),
      totalAmount: formatVnd(quotation.totalAmount),
      budget:
        `Ngân sách ${formatVnd(quotation.budgetMinSnapshot)} – ${formatVnd(quotation.budgetMaxSnapshot)} ` +
        `(dung sai ${new Decimal(quotation.tolerancePercentSnapshot).toString()}%)`,
      withinBudget: quotation.withinBudget,
    });
    return {
      data,
      contentType: 'application/pdf',
      fileName: `${quotation.quotationNo}.pdf`,
    };
  }

  // ---------- Staff phụ trách / Admin ----------

  /**
   * Sửa hạn hiệu lực khi DRAFT.
   * @throws NotFoundError `QUOTATION_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_STAFF`
   * @throws BusinessRuleError `INVALID_QUOTATION_STATUS_TRANSITION` | `QUOTATION_VALID_UNTIL_PAST`
   */
  async update(
    id: string,
    actor: AuthUser,
    patch: { validUntil?: string | null },
  ): Promise<QuotationDetail> {
    await this.getManaged(id, actor);
    if (patch.validUntil) this.assertNotPast(patch.validUntil);
    await this.uow.run(async () => {
      const locked = await this.lockOrThrow(id);
      if (patch.validUntil !== undefined) {
        locked.updateValidUntil(patch.validUntil);
      }
      await this.quotations.saveState(locked);
    });
    return this.detailOf(await this.getOrThrow(id));
  }

  /**
   * DRAFT → SENT (chưa có hạn → hôm nay + 14 ngày), commit xong email khách.
   * @throws BusinessRuleError `INVALID_QUOTATION_STATUS_TRANSITION` | `QUOTATION_VALID_UNTIL_PAST`
   */
  async send(id: string, actor: AuthUser): Promise<QuotationDetail> {
    const { project } = await this.getManaged(id, actor);
    const today = this.toVnDate(this.clock.now());
    const sent = await this.uow.run(async () => {
      const locked = await this.lockOrThrow(id);
      if (locked.validUntil) this.assertNotPast(locked.validUntil);
      locked.send(this.addDays(today, DEFAULT_QUOTATION_VALID_DAYS));
      await this.quotations.saveState(locked);
      return locked;
    });
    const customer = await this.users.findById(project.customerId);
    if (customer) {
      await this.sendQuietly(
        customer,
        quotationSentEmail({
          fullName: customer.fullName,
          quotationNo: sent.quotationNo,
          projectTitle: project.title,
          totalAmount: formatVnd(sent.totalAmount),
          validUntil: sent.validUntil ?? '',
        }),
      );
    }
    return this.detailOf(await this.getOrThrow(id));
  }

  /**
   * Gia hạn báo giá SENT (kể cả đã hết hạn) để khách trả lời tiếp; dòng báo giá và tổng tiền giữ nguyên. Email khách.
   * @throws NotFoundError `QUOTATION_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_STAFF`
   * @throws BusinessRuleError `INVALID_QUOTATION_STATUS_TRANSITION` | `QUOTATION_VALID_UNTIL_PAST`
   *   | `QUOTATION_VALID_UNTIL_NOT_LATER`
   */
  async extend(
    id: string,
    actor: AuthUser,
    validUntil: string,
  ): Promise<QuotationDetail> {
    const { project } = await this.getManaged(id, actor);
    this.assertNotPast(validUntil);
    const extended = await this.uow.run(async () => {
      const locked = await this.lockOrThrow(id);
      locked.extendValidity(validUntil);
      await this.quotations.saveState(locked);
      return locked;
    });
    await this.notifications.notifyCustomer(project, {
      headline: `Báo giá ${extended.quotationNo} đã được gia hạn đến ${validUntil}`,
      next: 'Vui lòng đăng nhập hệ thống, mở dự án để chấp nhận hoặc yêu cầu đổi báo giá trước hạn này.',
    });
    return this.detailOf(await this.getOrThrow(id));
  }

  // ---------- Customer của dự án ----------

  /**
   * SENT → ACCEPTED, commit xong email Staff phụ trách và Lead.
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `INVALID_QUOTATION_STATUS_TRANSITION` | `QUOTATION_EXPIRED`
   */
  async accept(id: string, actor: AuthUser): Promise<QuotationDetail> {
    const { project } = await this.getForCustomer(id, actor);
    const today = this.toVnDate(this.clock.now());
    await this.uow.run(async () => {
      const locked = await this.lockOrThrow(id);
      if (
        locked.status === 'SENT' &&
        locked.validUntil &&
        locked.validUntil < today
      ) {
        throw new BusinessRuleError(
          'QUOTATION_EXPIRED',
          'Báo giá đã hết hạn hiệu lực, vui lòng liên hệ Staff phụ trách',
          { validUntil: locked.validUntil },
        );
      }
      locked.accept(this.clock.now());
      await this.quotations.saveState(locked);
    });
    const detail = await this.detailOf(await this.getOrThrow(id));
    await this.notifyStaff(project, detail.quotation, true, null);
    await this.notifications.notifyLead(project, {
      headline: `Khách hàng đã chấp nhận báo giá ${detail.quotation.quotationNo}`,
      next: 'Vui lòng chuẩn bị ảnh render và nộp hồ sơ bàn giao (sau khi khách thanh toán đợt phối cảnh 3D).',
    });
    return detail;
  }

  /**
   * Khách yêu cầu đổi: SENT → CHANGES_REQUESTED; bản RENDER_3D đã duyệt → REVISION_REQUESTED (ghi `revision_requests`
   * với lý do); dự án QUOTING → PRODUCT_SELECTION. Cùng một transaction; commit xong email Staff phụ trách và Lead.
   * Giới hạn: số báo giá CHANGES_REQUESTED của vòng 3D hiện tại < `contracts.max_revisions_per_stage` (cùng giá trị
   * giới hạn sửa Major). Báo giá bị hủy khi khách mở lại bản 2D nằm ở vòng 3D cũ nên không tính.
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * `items`: các món khách muốn đổi (kèm mẫu đề xuất / ghi chú), thành comment ghim vào món ở bản Lead sửa tiếp.
   * @throws BadRequestError `DUPLICATE_QUOTATION_ITEMS`
   * @throws BusinessRuleError `QUOTATION_CHANGE_LIMIT_REACHED` (`details`: `{ limit, used }`)
   *   | `INVALID_QUOTATION_STATUS_TRANSITION` | `INVALID_PROJECT_STATUS_TRANSITION` | `QUOTATION_ITEM_NOT_FOUND`
   *   | `INVALID_PROPOSED_PRODUCT`
   */
  async requestChanges(
    id: string,
    reason: string,
    actor: AuthUser,
    items: readonly QuotationChangeItemDto[] = [],
  ): Promise<QuotationDetail> {
    const { project } = await this.getForCustomer(id, actor);
    const pins = await this.changePinsOf(id, items);
    await this.uow.run(async () => {
      const locked = await this.lockOrThrow(id);
      const { used, limit } = await this.changeRequestUsage(project.id);
      if (used >= limit) {
        throw new BusinessRuleError(
          'QUOTATION_CHANGE_LIMIT_REACHED',
          'Đã dùng hết lượt yêu cầu đổi báo giá; khách chấp nhận báo giá hoặc trao đổi với Staff phụ trách',
          { limit, used },
        );
      }
      locked.requestChanges();
      await this.quotations.saveState(locked);
      const reopened = await this.designs.reopenApprovedRender(
        locked.designVersionId,
        reason,
        actor.id,
      );
      await this.designComments.pinChangeRequestItems(
        locked.designVersionId,
        reopened,
        actor.id,
        pins,
      );
      await this.projects.reopenProductSelection(project.id);
    });
    const detail = await this.detailOf(await this.getOrThrow(id));
    await this.notifyStaff(project, detail.quotation, false, reason);
    await this.notifications.notifyLead(project, {
      headline: `Khách hàng yêu cầu đổi báo giá ${detail.quotation.quotationNo}`,
      quote: reason,
      next:
        (pins.length
          ? `Khách đã ghim ${pins.length} món cần đổi trên bản vẽ (tab Comments). `
          : '') +
        'Dự án đã quay về bước chọn sản phẩm. Vui lòng đổi mẫu theo góp ý rồi lưu bản mới để khách duyệt lại.',
    });
    return detail;
  }

  /**
   * Dòng báo giá khách chọn → lựa chọn sản phẩm của món (để ghim). Kiểm trước khi đổi trạng thái.
   * @throws BadRequestError `DUPLICATE_QUOTATION_ITEMS`
   * @throws BusinessRuleError `QUOTATION_ITEM_NOT_FOUND`
   */
  private async changePinsOf(
    quotationId: string,
    items: readonly QuotationChangeItemDto[],
  ): Promise<ChangeRequestPin[]> {
    if (!items.length) return [];
    const ids = items.map((i) => i.quotationItemId);
    const duplicates = ids.filter((x, i) => ids.indexOf(x) !== i);
    if (duplicates.length) {
      throw new BadRequestError(
        'DUPLICATE_QUOTATION_ITEMS',
        'Mỗi dòng báo giá chỉ gửi một lần',
        { quotationItemIds: [...new Set(duplicates)] },
      );
    }
    const lines = new Map(
      (await this.quotations.findItems(quotationId)).map((l) => [l.id, l]),
    );
    const missing = ids.filter((x) => !lines.has(x));
    if (missing.length) {
      throw new BusinessRuleError(
        'QUOTATION_ITEM_NOT_FOUND',
        'Dòng báo giá không thuộc báo giá này',
        { quotationItemIds: missing },
      );
    }
    return items.map((i) => ({
      productSelectionId: lines.get(i.quotationItemId)!.productSelectionId,
      proposedProductId: i.proposedProductId ?? null,
      note: i.note?.trim() || null,
    }));
  }

  // ---------- Private ----------

  /** Người không xem được dự án / Customer với bản DRAFT → 404 (không lộ báo giá tồn tại). */
  private async getViewable(
    id: string,
    actor: AuthUser,
  ): Promise<{ quotation: Quotation; project: Project }> {
    const quotation = await this.getOrThrow(id);
    let project: Project;
    try {
      project = await this.projects.getAccessibleProject(
        quotation.designVersion!.projectId,
        actor,
      );
    } catch (error) {
      if (error instanceof NotFoundError) throw this.notFound(id);
      throw error;
    }
    if (actor.role === 'CUSTOMER' && !quotation.isVisibleToCustomer()) {
      throw this.notFound(id);
    }
    return { quotation, project };
  }

  /** Staff phụ trách / Admin. @throws ForbiddenError `NOT_PROJECT_STAFF` */
  private async getManaged(
    id: string,
    actor: AuthUser,
  ): Promise<{ quotation: Quotation; project: Project }> {
    const { quotation } = await this.getViewable(id, actor);
    const project = await this.projects.getManagedProject(
      quotation.designVersion!.projectId,
      actor,
    );
    return { quotation, project };
  }

  /** Customer của dự án. @throws ForbiddenError `NOT_PROJECT_CUSTOMER` */
  private async getForCustomer(
    id: string,
    actor: AuthUser,
  ): Promise<{ quotation: Quotation; project: Project }> {
    const viewable = await this.getViewable(id, actor);
    if (actor.role !== 'CUSTOMER' || viewable.project.customerId !== actor.id) {
      throw new ForbiddenError(
        'NOT_PROJECT_CUSTOMER',
        'Chỉ khách hàng của dự án mới thực hiện được thao tác này',
        { projectId: viewable.project.id },
      );
    }
    return viewable;
  }

  private async getOrThrow(id: string): Promise<Quotation> {
    const quotation = await this.quotations.findById(id);
    if (!quotation) throw this.notFound(id);
    return quotation;
  }

  private async lockOrThrow(id: string): Promise<Quotation> {
    const quotation = await this.quotations.findByIdForUpdate(id);
    if (!quotation) throw this.notFound(id);
    return quotation;
  }

  private notFound(id: string): NotFoundError {
    return new NotFoundError('QUOTATION_NOT_FOUND', 'Không tìm thấy báo giá', {
      quotationId: id,
    });
  }

  private async detailOf(quotation: Quotation): Promise<QuotationDetail> {
    const { used, limit } = await this.changeRequestUsage(
      quotation.designVersion!.projectId,
    );
    await this.quotations.attachCancelReasons([quotation]);
    return {
      quotation,
      items: await this.quotations.findItems(quotation.id),
      budgetLimit: this.budgetLimitOf(
        quotation.budgetMaxSnapshot,
        quotation.tolerancePercentSnapshot,
      ).toFixed(2),
      changeRequestsUsed: used,
      changeRequestLimit: limit,
    };
  }

  /**
   * Lượt yêu cầu đổi báo giá đã dùng = báo giá CHANGES_REQUESTED do khách yêu cầu đổi (không tính báo giá bị hủy do
   * mở lại bản 2D, `cancelReason = LAYOUT_REOPENED`) trỏ tới một version RENDER_3D của vòng 3D hiện tại
   * (`DesignsService.currentRenderRoundVersionIds`); mở lại bản 2D rồi duyệt lại bắt đầu vòng mới (lượt tính lại từ 0).
   * Giới hạn = `DesignsService.maxRevisionsPerStage` (như giới hạn sửa Major).
   */
  private async changeRequestUsage(
    projectId: string,
  ): Promise<ChangeRequestUsage> {
    const [roundIds, limit] = await Promise.all([
      this.designs.currentRenderRoundVersionIds(projectId),
      this.designs.maxRevisionsPerStage(projectId),
    ]);
    const used =
      await this.quotations.countChangeRequestsByVersionIds(roundIds);
    return { used, limit };
  }

  /** Quy tắc 10: `budget_max × (1 + tolerance/100)`. */
  private budgetLimit(project: Project): Decimal {
    return this.budgetLimitOf(
      project.budgetMax,
      project.budgetTolerancePercent,
    );
  }

  private budgetLimitOf(budgetMax: string, tolerancePercent: string): Decimal {
    return new Decimal(budgetMax).times(
      new Decimal(1).plus(new Decimal(tolerancePercent).dividedBy(100)),
    );
  }

  /** @throws BusinessRuleError `QUOTATION_VALID_UNTIL_PAST` */
  private assertNotPast(validUntil: string): void {
    const today = this.toVnDate(this.clock.now());
    if (validUntil < today) {
      throw new BusinessRuleError(
        'QUOTATION_VALID_UNTIL_PAST',
        'Hạn hiệu lực báo giá không được trước hôm nay',
        { validUntil, today },
      );
    }
  }

  /** `YYYY-MM-DD` theo giờ Việt Nam. */
  private toVnDate(date: Date): string {
    return new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
  }

  private addDays(date: string, days: number): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
      .toISOString()
      .slice(0, 10);
  }

  /** `2.00` → `2`, `1.50` → `1,5`. */
  private formatQuantity(quantity: string): string {
    return new Decimal(quantity).toString().replace('.', ',');
  }

  private renderCsv(
    quotation: Quotation,
    items: readonly QuotationItem[],
  ): Buffer {
    const cell = (v: string) =>
      /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
    const row = (cells: string[]) => cells.map(cell).join(',');
    const lines = [
      row([
        'Nhóm',
        'Tên sản phẩm',
        'Nhà cung cấp',
        'Đơn vị',
        'Số lượng',
        'Đơn giá',
        'Thành tiền',
      ]),
      ...items.map((i) =>
        row([
          GROUP_LABELS[i.costCategory],
          i.productNameSnapshot,
          i.supplier?.companyName ?? '',
          UNIT_LABELS[i.unit],
          i.quantity,
          i.unitPrice,
          i.lineTotal,
        ]),
      ),
      '',
      row(['', 'Tiền sản phẩm', '', '', '', '', quotation.productsSubtotal]),
      row(['', 'Phí thiết kế', '', '', '', '', quotation.designFee]),
      row(['', 'Tổng cộng', '', '', '', '', quotation.totalAmount]),
    ];
    return Buffer.from(`﻿${lines.join('\r\n')}\r\n`, 'utf8');
  }

  private async notifyStaff(
    project: Project,
    quotation: Quotation,
    accepted: boolean,
    reason: string | null,
  ): Promise<void> {
    const [staff, customer] = await Promise.all([
      this.users.findById(project.staffId),
      this.users.findById(project.customerId),
    ]);
    if (!staff) return;
    await this.sendQuietly(
      staff,
      quotationResponseEmail({
        fullName: staff.fullName,
        quotationNo: quotation.quotationNo,
        projectTitle: project.title,
        customerName: customer?.fullName ?? '',
        accepted,
        reason,
      }),
    );
  }

  /** Email thông báo: lỗi chỉ ghi log, không làm hỏng thao tác đã commit. */
  private async sendQuietly(to: User, mail: MailContent): Promise<void> {
    try {
      await this.mailer.send({ to: to.email, ...mail });
    } catch (error) {
      this.logger.error(
        `Không gửi được email "${mail.subject}" cho user ${to.id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  // ---------- thống kê (dashboard Admin) ----------

  /** Số báo giá theo trạng thái (trạng thái không có dòng thì vắng mặt) và tổng `total_amount` báo giá ACCEPTED. */
  async getQuotationStats(): Promise<{
    byStatus: Partial<Record<QuotationStatus, number>>;
    acceptedValue: string;
  }> {
    const totals = await this.quotations.sumTotalAmountByStatus();
    return {
      byStatus: Object.fromEntries(
        Object.entries(totals).map(([status, t]) => [status, t.count]),
      ),
      acceptedValue: new Decimal(totals.ACCEPTED?.total ?? 0).toFixed(2),
    };
  }
}
