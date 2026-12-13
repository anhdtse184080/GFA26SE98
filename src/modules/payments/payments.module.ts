import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ContractsModule } from '../contracts/contracts.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { UsersModule } from '../users/users.module.js';
import { PaymentTransaction } from './entities/payment-transaction.entity.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsRepository } from './payments.repository.js';
import { PaymentsService } from './payments.service.js';

/** `payment_transactions` + cổng PayOS. Phụ thuộc `contracts` (đợt thanh toán), `projects` (email Lead),
 * `users` (người trả, email Staff). */
@Module({
  imports: [
    TypeOrmModule.forFeature([PaymentTransaction]),
    ContractsModule,
    ProjectsModule,
    UsersModule,
  ],
  controllers: [PaymentsController],
  providers: [PaymentsService, PaymentsRepository],
  exports: [PaymentsService],
})
export class PaymentsModule {}
