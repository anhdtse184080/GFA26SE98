import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BusinessRuleError } from '../../common/errors/index.js';
import { ContractsService } from '../contracts/contracts.service.js';
import type { MilestoneStageType } from '../contracts/entities/payment-milestone.entity.js';
import { DesignProductsService } from '../designs/design-products.service.js';
import { HandoverService } from '../quotations/handover.service.js';

/**
 * Job định kỳ (DB_CONTEXT §6 quy tắc 8):
 * - Tự duyệt: đợt theo giai đoạn (LAYOUT_2D, RENDER_3D, FINAL_PACKAGE) có `review_deadline` đã qua mà khách chưa duyệt /
 *   chưa yêu cầu sửa → hệ thống duyệt thay khách (`auto_approved = true`), đợt INVOICED. Không duyệt được (bản không đạt
 *   điều kiện duyệt…) → bỏ hạn duyệt và báo Staff phụ trách.
 * - OVERDUE: đợt INVOICED quá `due_date` → OVERDUE, báo khách và Staff phụ trách.
 * Mỗi đợt xử lý trong transaction riêng; lỗi một đợt không dừng cả job. Một lần chạy chưa xong thì lần sau bỏ qua.
 */
@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);
  private autoApproving = false;
  private markingOverdue = false;

  constructor(
    private readonly contracts: ContractsService,
    private readonly designProducts: DesignProductsService,
    private readonly handover: HandoverService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'auto-approve-stages' })
  async autoApproveStages(): Promise<void> {
    if (this.autoApproving) return;
    this.autoApproving = true;
    try {
      const due = await this.contracts.findMilestonesDueForAutoApproval(
        new Date(),
      );
      for (const { milestone, contract } of due) {
        const { stageType } = milestone;
        try {
          if (stageType === 'FINAL_PACKAGE') {
            await this.handover.autoApprove(contract.projectId);
          } else if (stageType === 'LAYOUT_2D' || stageType === 'RENDER_3D') {
            await this.designProducts.autoApproveStage(
              contract.projectId,
              stageType,
            );
          } else {
            continue;
          }
          this.logger.log(
            `Tự duyệt đợt ${stageType} của dự án ${contract.projectId} (hết hạn duyệt)`,
          );
        } catch (error) {
          await this.handleAutoApprovalError(
            contract.projectId,
            stageType,
            error,
          );
        }
      }
    } catch (error) {
      this.logger.error(
        'Job tự duyệt lỗi',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.autoApproving = false;
    }
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'mark-overdue-milestones' })
  async markOverdueMilestones(): Promise<void> {
    if (this.markingOverdue) return;
    this.markingOverdue = true;
    try {
      const marked = await this.contracts.markOverdueMilestones();
      if (marked > 0) {
        this.logger.log(`Đánh dấu ${marked} đợt thanh toán quá hạn`);
      }
    } catch (error) {
      this.logger.error(
        'Job OVERDUE lỗi',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.markingOverdue = false;
    }
  }

  /**
   * Vi phạm nghiệp vụ (bản không đạt điều kiện duyệt, dự án sai trạng thái…): bỏ hạn duyệt, báo Staff phụ trách.
   * Lỗi khác (CSDL, xung đột ghi đồng thời…): chỉ ghi log, lần chạy sau thử lại.
   */
  private async handleAutoApprovalError(
    projectId: string,
    stageType: MilestoneStageType,
    error: unknown,
  ): Promise<void> {
    if (!(error instanceof BusinessRuleError)) {
      this.logger.error(
        `Lỗi khi tự duyệt đợt ${stageType} của dự án ${projectId}`,
        error instanceof Error ? error.stack : String(error),
      );
      return;
    }
    this.logger.warn(
      `Không tự duyệt được đợt ${stageType} của dự án ${projectId}: ${error.code}`,
    );
    try {
      await this.contracts.abandonAutoApproval(
        projectId,
        stageType,
        error.message,
      );
    } catch (abandonError) {
      this.logger.error(
        `Không bỏ được hạn duyệt đợt ${stageType} của dự án ${projectId}`,
        abandonError instanceof Error
          ? abandonError.stack
          : String(abandonError),
      );
    }
  }
}
