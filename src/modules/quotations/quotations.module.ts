import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ContractsModule } from '../contracts/contracts.module.js';
import { DesignsModule } from '../designs/designs.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { UsersModule } from '../users/users.module.js';
import { QuotationItem } from './entities/quotation-item.entity.js';
import { HandoverService } from './handover.service.js';
import { Quotation } from './entities/quotation.entity.js';
import { QuotationsController } from './quotations.controller.js';
import { QuotationsRepository } from './quotations.repository.js';
import { QuotationsService } from './quotations.service.js';

/**
 * `quotations` + `quotation_items` (Core 5). Phụ thuộc `designs` (món đã chọn, mở lại bản RENDER_3D),
 * `contracts` (phí thiết kế), `projects` (quyền xem, ngân sách, trạng thái), `users` (email).
 * Nghe event `design.render-approved` để tạo báo giá trong transaction duyệt.
 * Bàn giao (`HandoverService`): hồ sơ của bản RENDER_3D cuối, duyệt bản cuối, đợt FINAL_PACKAGE (qua `contracts`).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Quotation, QuotationItem]),
    DesignsModule,
    ContractsModule,
    ProjectsModule,
    UsersModule,
  ],
  controllers: [QuotationsController],
  providers: [QuotationsService, HandoverService, QuotationsRepository],
  exports: [QuotationsService, HandoverService],
})
export class QuotationsModule {}
