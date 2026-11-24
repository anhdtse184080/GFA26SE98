import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Public, Roles } from '../../common/auth/decorators.js';
import { ContactInquiriesService } from './contact-inquiries.service.js';
import {
  ContactInquiriesQueryDto,
  CreateContactInquiryDto,
  DEFAULT_INQUIRY_LIST_LIMIT,
  UpdateContactInquiryDto,
} from './dto/contact-inquiries.dto.js';
import {
  ContactInquiryCreatedResponseDto,
  ContactInquiryListResponseDto,
  ContactInquiryResponseDto,
} from './dto/contact-inquiries.response.dto.js';

/** Form công khai: 3 lần / phút / IP, riêng cho route này (không dùng cấu hình chung của auth). */
const CONTACT_FORM_THROTTLE = { default: { limit: 3, ttl: 60_000 } };

/** Hộp thư liên hệ: khách vãng lai gửi form (công khai), Staff / Admin xem và xử lý. */
@ApiTags('contact-inquiries')
@Controller('contact-inquiries')
export class ContactInquiriesController {
  constructor(private readonly inquiries: ContactInquiriesService) {}

  /** Gửi form liên hệ (không cần đăng nhập). Ô honeypot `website` có giá trị → trả thành công giả, không lưu. */
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle(CONTACT_FORM_THROTTLE)
  @Post()
  create(
    @Body() dto: CreateContactInquiryDto,
  ): Promise<ContactInquiryCreatedResponseDto> {
    return this.inquiries.create({
      fullName: dto.fullName,
      email: dto.email,
      phone: dto.phone ?? null,
      topic: dto.topic,
      propertyType: dto.propertyType ?? null,
      message: dto.message,
      website: dto.website ?? null,
    });
  }

  /** Danh sách mới nhất trước; `counts` theo trạng thái trên toàn hộp thư. */
  @Roles('STAFF', 'ADMIN')
  @Get()
  async list(
    @Query() query: ContactInquiriesQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContactInquiryListResponseDto> {
    return ContactInquiryListResponseDto.from(
      await this.inquiries.list(
        {
          status: query.status,
          topic: query.topic,
          q: query.q,
          mine: query.mine,
          limit: query.limit ?? DEFAULT_INQUIRY_LIST_LIMIT,
        },
        actor,
      ),
    );
  }

  /** 404 CONTACT_INQUIRY_NOT_FOUND. */
  @Roles('STAFF', 'ADMIN')
  @Get(':id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ContactInquiryResponseDto> {
    return ContactInquiryResponseDto.from(await this.inquiries.get(id));
  }

  /** Đổi trạng thái / ghi chú / nhận xử lý (`assignToMe`). RESOLVED / SPAM ghi `handledAt`. */
  @Roles('STAFF', 'ADMIN')
  @Patch(':id')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateContactInquiryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContactInquiryResponseDto> {
    return ContactInquiryResponseDto.from(
      await this.inquiries.update(
        id,
        {
          status: dto.status,
          staffNote: dto.staffNote,
          assignToMe: dto.assignToMe,
        },
        actor,
      ),
    );
  }
}
