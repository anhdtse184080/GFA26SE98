import { Module } from '@nestjs/common';
import { ChatModule } from '../chat/chat.module.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { DesignsModule } from '../designs/designs.module.js';
import { QuotationsModule } from '../quotations/quotations.module.js';
import { SchedulerService } from './scheduler.service.js';

/**
 * Job định kỳ: tự duyệt khi hết hạn duyệt, đánh dấu đợt thanh toán OVERDUE (DB_CONTEXT §6 quy tắc 8), đóng cuộc gọi
 * video không ai nhận (quy tắc 16). Không có controller, không có bảng riêng: đọc / ghi qua service của `contracts`,
 * `designs`, `quotations`, `chat`. `ScheduleModule.forRoot()` đăng ký ở `AppModule`.
 */
@Module({
  imports: [ContractsModule, DesignsModule, QuotationsModule, ChatModule],
  providers: [SchedulerService],
})
export class SchedulerModule {}
