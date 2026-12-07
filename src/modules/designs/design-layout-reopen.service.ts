import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { BusinessRuleError } from '../../common/errors/index.js';
import { layoutReopenedEmail } from '../../common/mail-templates/layout-reopened.template.js';
import type { MailContent } from '../../common/mail-templates/mail-layout.js';
import { MAILER, type Mailer } from '../../common/ports/mailer.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import type { Quotation } from '../quotations/entities/quotation.entity.js';
import { QuotationsRepository } from '../quotations/quotations.repository.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { CommentsRepository } from './comments.repository.js';
import { DesignsService, type VersionDetail } from './designs.service.js';
import { Comment } from './entities/comment.entity.js';

/**
 * Khách mở lại một bản mặt bằng 2D khi đang ở bước chọn sản phẩm hoặc báo giá (`POST /design-versions/:id/layout-reopening`).
 * Tách khỏi `DesignsService` (đã ~800 dòng) vì cần thêm Users + Mailer; phần đổi version nằm ở
 * `DesignsService.reopenLayout`.
 */
@Injectable()
export class DesignLayoutReopenService {
  private readonly logger = new Logger(DesignLayoutReopenService.name);

  constructor(
    private readonly designs: DesignsService,
    private readonly comments: CommentsRepository,
    private readonly projects: ProjectsService,
    private readonly users: UsersService,
    private readonly quotations: QuotationsRepository,
    private readonly uow: UnitOfWork,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /**
   * Khách của dự án (PRODUCT_SELECTION hoặc QUOTING) chọn một bản LAYOUT_2D bất kỳ (bản cũ SUPERSEDED hoặc chính bản
   * APPROVED) để quay về bước mặt bằng. Một transaction:
   * - dự án QUOTING: khóa báo giá mới nhất của dự án; ACCEPTED → `QUOTATION_ALREADY_ACCEPTED` (đã sang thanh toán);
   *   SENT / DRAFT → CHANGES_REQUESTED (báo giá bị hủy; không tạo yêu cầu sửa 3D vì mọi bản 3D sẽ SUPERSEDED);
   *   dự án QUOTING → PRODUCT_SELECTION rồi đi tiếp như PRODUCT_SELECTION;
   * - `DesignsService.reopenLayout`: tính 1 lượt Major của giai đoạn LAYOUT_2D (hết lượt → `REVISION_LIMIT_REACHED`,
   *   rollback cả báo giá lẫn dự án), bản 2D mới (MAJOR) chép từ bản được chọn, SUBMITTED; bản 2D đã duyệt và mọi
   *   bản 3D → SUPERSEDED;
   * - comment gốc ghi lý do trên bản mới: RESOLVED, `system_kind = REOPEN_REASON` (bản ghi, không phải yêu cầu sửa;
   *   Lead thấy trong comment của bản đó và nhận email). Khách duyệt được ngay bản mở lại; muốn sửa thêm thì thêm
   *   comment thường. Lead vẫn upload bản sửa Minor / Major như thường;
   * - dự án PRODUCT_SELECTION → IN_DESIGN.
   * Đợt thanh toán LAYOUT_2D giữ nguyên. Commit xong email Lead và Staff phụ trách (thêm "Báo giá hiện tại đã bị hủy"
   * khi đi từ QUOTING).
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `INVALID_DESIGN_VERSION` (không phải bản LAYOUT_2D) | `PROJECT_NOT_REOPENABLE` (dự án
   *   không ở PRODUCT_SELECTION / QUOTING) | `QUOTATION_ALREADY_ACCEPTED` | `REVISION_LIMIT_REACHED` (hết lượt Major
   *   của giai đoạn 2D) | `INVALID_DESIGN_VERSION_STATUS_TRANSITION` (bản 2D đang chờ duyệt)
   * @throws ConflictError `DESIGN_VERSION_CONFLICT`
   */
  async reopen(
    versionId: string,
    actor: AuthUser,
    reason: string,
  ): Promise<VersionDetail> {
    const { version, project } = await this.designs.getAccessibleVersion(
      versionId,
      actor,
    );
    this.designs.assertProjectCustomer(project, actor);
    if (version.versionType !== 'LAYOUT_2D') {
      throw new BusinessRuleError(
        'INVALID_DESIGN_VERSION',
        'Chỉ mở lại được bản mặt bằng (LAYOUT_2D)',
        { designVersionId: versionId, versionType: version.versionType },
      );
    }
    if (
      project.status !== 'PRODUCT_SELECTION' &&
      project.status !== 'QUOTING'
    ) {
      throw new BusinessRuleError(
        'PROJECT_NOT_REOPENABLE',
        'Chỉ mở lại được bản mặt bằng khi dự án đang ở bước chọn sản phẩm hoặc báo giá',
        { status: project.status },
      );
    }
    const fromQuoting = project.status === 'QUOTING';
    const label = (await this.designs.labelsOfStage(version)).get(version.id);
    const reopened = await this.uow.run(async () => {
      // Kiểm hết trước khi ghi (báo giá ACCEPTED, lượt Major trong reopenLayout); lỗi sau đó vẫn rollback cả transaction.
      const quotation = fromQuoting
        ? await this.lockCancellableQuotation(project.id)
        : null;
      const created = await this.designs.reopenLayout(versionId);
      if (fromQuoting) await this.cancelQuotation(project.id, quotation);
      // Ghi thẳng qua repository: lúc này dự án vẫn PRODUCT_SELECTION nên comment trên bản 2D đang bị khóa.
      await this.comments.save(
        Object.assign(new Comment(), {
          designVersionId: created.id,
          designElementId: null,
          floorId: null,
          parentCommentId: null,
          authorId: actor.id,
          content: reason,
          pinPosition: null,
          // Bản ghi lý do, không phải yêu cầu sửa: RESOLVED nên không chặn khách duyệt (COMMENTS_OPEN).
          status: 'RESOLVED',
          addressedInVersionId: null,
          proposedProductId: null,
          systemKind: 'REOPEN_REASON',
        } satisfies Partial<Comment>),
      );
      await this.projects.reopenLayoutStage(project.id);
      return created;
    });
    await this.notifyTeam(project, label ?? '', reason, fromQuoting);
    return this.designs.getVersion(reopened.id, actor);
  }

  /**
   * Dự án QUOTING (trong transaction của `reopen`): khóa báo giá mới nhất (`FOR UPDATE`), chưa ghi gì.
   * @throws BusinessRuleError `QUOTATION_ALREADY_ACCEPTED`
   */
  private async lockCancellableQuotation(
    projectId: string,
  ): Promise<Quotation | null> {
    const latest =
      await this.quotations.findLatestByProjectForUpdate(projectId);
    if (latest?.status === 'ACCEPTED') {
      throw new BusinessRuleError(
        'QUOTATION_ALREADY_ACCEPTED',
        'Báo giá đã được chấp nhận (đã sang bước thanh toán), không mở lại được bản mặt bằng',
        { quotationId: latest.id },
      );
    }
    return latest;
  }

  /**
   * Hủy báo giá đã khóa (SENT / DRAFT → CHANGES_REQUESTED; CHANGES_REQUESTED / EXPIRED giữ nguyên) rồi dự án
   * QUOTING → PRODUCT_SELECTION (sau đó `reopen` chuyển tiếp → IN_DESIGN, không đi thẳng QUOTING → IN_DESIGN).
   */
  private async cancelQuotation(
    projectId: string,
    quotation: Quotation | null,
  ): Promise<void> {
    if (
      quotation &&
      (quotation.status === 'SENT' || quotation.status === 'DRAFT')
    ) {
      quotation.requestChanges();
      await this.quotations.saveState(quotation);
    }
    await this.projects.reopenProductSelection(projectId);
  }

  /** Email Lead và Staff phụ trách (sau commit; lỗi gửi chỉ ghi log). */
  private async notifyTeam(
    project: Project,
    versionLabel: string,
    reason: string,
    quotationCancelled: boolean,
  ): Promise<void> {
    const [customer, ...team] = await Promise.all([
      this.users.findById(project.customerId),
      project.designerId ? this.users.findById(project.designerId) : null,
      this.users.findById(project.staffId),
    ]);
    for (const to of team) {
      if (!to) continue;
      await this.sendQuietly(
        to,
        layoutReopenedEmail({
          fullName: to.fullName,
          projectTitle: project.title,
          customerName: customer?.fullName ?? '',
          versionLabel,
          reason,
          quotationCancelled,
        }),
      );
    }
  }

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
}
