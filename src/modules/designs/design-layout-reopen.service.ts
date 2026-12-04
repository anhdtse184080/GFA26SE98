import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { BusinessRuleError } from '../../common/errors/index.js';
import { layoutReopenedEmail } from '../../common/mail-templates/layout-reopened.template.js';
import type { MailContent } from '../../common/mail-templates/mail-layout.js';
import { MAILER, type Mailer } from '../../common/ports/mailer.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { CommentsRepository } from './comments.repository.js';
import { DesignsService, type VersionDetail } from './designs.service.js';
import { Comment } from './entities/comment.entity.js';

/**
 * Khách mở lại một bản mặt bằng 2D khi đang ở bước chọn sản phẩm (`POST /design-versions/:id/layout-reopening`).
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
    private readonly uow: UnitOfWork,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /**
   * Khách của dự án (PRODUCT_SELECTION) chọn một bản LAYOUT_2D bất kỳ (bản cũ SUPERSEDED hoặc chính bản APPROVED) để
   * quay về bước mặt bằng. Một transaction: `DesignsService.reopenLayout` (bản 2D mới chép từ bản được chọn,
   * SUBMITTED; bản 2D đã duyệt và mọi bản 3D → SUPERSEDED), comment gốc OPEN với lý do trên bản mới (Lead thấy ngay
   * trong workspace; khách duyệt bị `COMMENTS_OPEN` tới khi Lead ADDRESSED và khách ACCEPT, không cần Lead upload;
   * Lead vẫn upload bản sửa Minor / Major như thường), dự án
   * PRODUCT_SELECTION → IN_DESIGN. Đợt thanh toán LAYOUT_2D giữ nguyên. Commit xong email Lead và Staff phụ trách.
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `INVALID_DESIGN_VERSION` (không phải bản LAYOUT_2D) | `PROJECT_NOT_IN_PRODUCT_SELECTION`
   *   | `INVALID_DESIGN_VERSION_STATUS_TRANSITION` (bản 2D đang chờ duyệt)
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
    if (project.status !== 'PRODUCT_SELECTION') {
      throw new BusinessRuleError(
        'PROJECT_NOT_IN_PRODUCT_SELECTION',
        'Chỉ mở lại được bản mặt bằng khi dự án đang ở bước chọn sản phẩm',
        { status: project.status },
      );
    }
    const label = (await this.designs.labelsOfStage(version)).get(version.id);
    const reopened = await this.uow.run(async () => {
      const created = await this.designs.reopenLayout(versionId);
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
          status: 'OPEN',
          addressedInVersionId: null,
          proposedProductId: null,
        } satisfies Partial<Comment>),
      );
      await this.projects.reopenLayoutStage(project.id);
      return created;
    });
    await this.notifyTeam(project, label ?? '', reason);
    return this.designs.getVersion(reopened.id, actor);
  }

  /** Email Lead và Staff phụ trách (sau commit; lỗi gửi chỉ ghi log). */
  private async notifyTeam(
    project: Project,
    versionLabel: string,
    reason: string,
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
