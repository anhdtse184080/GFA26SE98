import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { CommonModule } from './common/common.module.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { AdminDashboardModule } from './modules/admin-dashboard/admin-dashboard.module.js';
import { AiModule } from './modules/ai/ai.module.js';
import { ApartmentsModule } from './modules/apartments/apartments.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { ContactInquiriesModule } from './modules/contact-inquiries/contact-inquiries.module.js';
import { ContractsModule } from './modules/contracts/contracts.module.js';
import { DesignStylesModule } from './modules/design-styles/design-styles.module.js';
import { DesignsModule } from './modules/designs/designs.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { ProductsModule } from './modules/products/products.module.js';
import { ProjectsModule } from './modules/projects/projects.module.js';
import { QuotationsModule } from './modules/quotations/quotations.module.js';
import { SchedulerModule } from './modules/scheduler/scheduler.module.js';
import { SiteSurveysModule } from './modules/site-surveys/site-surveys.module.js';
import { UsersModule } from './modules/users/users.module.js';

@Module({
  imports: [
    AppConfigModule,
    CommonModule,
    EventEmitterModule.forRoot(),
    ScheduleModule.forRoot(),
    DatabaseModule,
    AuthModule,
    UsersModule,
    DesignStylesModule,
    CatalogModule,
    ProductsModule,
    ApartmentsModule,
    ProjectsModule,
    SiteSurveysModule,
    ContractsModule,
    PaymentsModule,
    DesignsModule,
    QuotationsModule,
    ChatModule,
    ContactInquiriesModule,
    AiModule,
    AdminDashboardModule,
    SchedulerModule,
  ],
})
export class AppModule {}
