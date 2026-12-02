import { Module } from '@nestjs/common';
import { ContactInquiriesModule } from '../contact-inquiries/contact-inquiries.module.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { QuotationsModule } from '../quotations/quotations.module.js';
import { UsersModule } from '../users/users.module.js';
import { AdminDashboardController } from './admin-dashboard.controller.js';
import { AdminDashboardService } from './admin-dashboard.service.js';

/**
 * `GET /admin/dashboard`: chỉ đọc, không có bảng riêng nên không có repository. Số liệu lấy qua service của
 * module sở hữu dữ liệu (ARCHITECTURE §7).
 */
@Module({
  imports: [
    UsersModule,
    ProjectsModule,
    ContractsModule,
    PaymentsModule,
    QuotationsModule,
    ContactInquiriesModule,
  ],
  controllers: [AdminDashboardController],
  providers: [AdminDashboardService],
})
export class AdminDashboardModule {}
