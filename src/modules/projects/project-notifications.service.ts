import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  projectUpdateEmail,
  type ProjectUpdateContent,
} from '../../common/mail-templates/project-update.template.js';
import { MAILER, type Mailer } from '../../common/ports/mailer.js';
import { UsersService } from '../users/users.service.js';
import type { Project } from './entities/project.entity.js';

/**
 * Email báo người cần làm bước tiếp theo của dự án (Lead, khách hàng). Gọi sau khi commit; lỗi gửi chỉ ghi log,
 * không làm hỏng thao tác đã xong.
 */
@Injectable()
export class ProjectNotificationsService {
  private readonly logger = new Logger(ProjectNotificationsService.name);

  constructor(
    private readonly users: UsersService,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /** Dự án chưa có Lead → bỏ qua. */
  async notifyLead(
    project: Pick<Project, 'title' | 'designerId'>,
    content: ProjectUpdateContent,
  ): Promise<void> {
    if (project.designerId) {
      await this.notify(project.designerId, project.title, content);
    }
  }

  async notifyCustomer(
    project: Pick<Project, 'title' | 'customerId'>,
    content: ProjectUpdateContent,
  ): Promise<void> {
    await this.notify(project.customerId, project.title, content);
  }

  private async notify(
    userId: string,
    projectTitle: string,
    content: ProjectUpdateContent,
  ): Promise<void> {
    try {
      const user = await this.users.findById(userId);
      if (!user) return;
      const mail = projectUpdateEmail({
        fullName: user.fullName,
        projectTitle,
        ...content,
      });
      await this.mailer.send({ to: user.email, ...mail });
    } catch (error) {
      this.logger.error(
        `Không gửi được email "${content.headline}" cho user ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
