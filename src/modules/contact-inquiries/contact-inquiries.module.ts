import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ContactInquiriesController } from './contact-inquiries.controller.js';
import { ContactInquiriesRepository } from './contact-inquiries.repository.js';
import { ContactInquiriesService } from './contact-inquiries.service.js';
import { ContactInquiry } from './entities/contact-inquiry.entity.js';

/** Hộp thư liên hệ từ form công khai (DB_CONTEXT v19): `contact_inquiries`. Không phụ thuộc module khác; export service cho dashboard Admin. */
@Module({
  imports: [TypeOrmModule.forFeature([ContactInquiry])],
  controllers: [ContactInquiriesController],
  providers: [ContactInquiriesService, ContactInquiriesRepository],
  exports: [ContactInquiriesService],
})
export class ContactInquiriesModule {}
