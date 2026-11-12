import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Public, Roles } from '../../common/auth/decorators.js';
import {
  PaymentLinkResponseDto,
  PaymentTransactionResponseDto,
  PaymentWebhookResponseDto,
} from './dto/payments.response.dto.js';
import { PaymentsService } from './payments.service.js';

/**
 * Thanh toán đợt qua PayOS: customer tạo link cho đợt đã phát hành, PayOS gọi webhook khi khách chuyển khoản.
 * Đợt DEPOSIT được trả → dự án CONTRACT_PENDING → REQUIREMENT_ANALYSIS.
 */
@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  /**
   * Customer của dự án tạo link thanh toán PayOS (QR) cho đợt INVOICED | OVERDUE; link cũ chưa trả bị hủy.
   * Đợt chưa phát hành / đã trả → 422 MILESTONE_NOT_PAYABLE; PayOS chưa cấu hình / lỗi → 503.
   */
  @Roles('CUSTOMER')
  @Post('payment-milestones/:id/payments')
  async create(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<PaymentLinkResponseDto> {
    return PaymentLinkResponseDto.from(
      await this.payments.createPayment(id, actor),
    );
  }

  /** Trạng thái giao dịch; còn PENDING thì đối soát với PayOS (frontend gọi sau khi PayOS chuyển về returnUrl). */
  @Roles('CUSTOMER', 'STAFF', 'ADMIN')
  @Get('payment-transactions/:id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<PaymentTransactionResponseDto> {
    return PaymentTransactionResponseDto.from(
      await this.payments.getTransaction(id, actor),
    );
  }

  /**
   * Webhook cổng thanh toán (ngoại lệ RPC, ARCHITECTURE §9a), không cần đăng nhập: xác thực bằng chữ ký.
   * Chỉ hỗ trợ `payos`; sai chữ ký → 400 INVALID_WEBHOOK_SIGNATURE.
   */
  @Public()
  @Post('payments/webhooks/:gateway')
  @HttpCode(HttpStatus.OK)
  async webhook(
    @Param('gateway') gateway: string,
    @Body() body: Record<string, unknown>,
  ): Promise<PaymentWebhookResponseDto> {
    await this.payments.handleWebhook(gateway, body);
    return { success: true };
  }
}
