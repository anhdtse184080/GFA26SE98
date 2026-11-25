import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Public, Roles } from '../../common/auth/decorators.js';
import {
  ContractPaymentTransactionsQueryDto,
  ListPaymentTransactionsQueryDto,
} from './dto/payments.dto.js';
import {
  ContractPaymentTransactionsResponseDto,
  PaymentLinkResponseDto,
  PaymentTransactionHistoryPageDto,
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

  /**
   * Lịch sử giao dịch: Customer – dự án của mình, Staff – dự án mình phụ trách, Admin – tất cả.
   * Mới nhất trước, mọi trạng thái (lọc `status`), không đối soát với PayOS.
   */
  @Roles('CUSTOMER', 'STAFF', 'ADMIN')
  @Get('payment-transactions')
  async list(
    @Query() query: ListPaymentTransactionsQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<PaymentTransactionHistoryPageDto> {
    return PaymentTransactionHistoryPageDto.from(
      await this.payments.list(actor, {
        page: query.page,
        limit: query.limit,
        status: query.status,
        projectId: query.projectId,
      }),
    );
  }

  /** Lịch sử giao dịch các đợt của một hợp đồng (ai xem được hợp đồng); không xem được → 404 CONTRACT_NOT_FOUND. */
  @Roles('CUSTOMER', 'STAFF', 'ADMIN')
  @Get('contracts/:id/payment-transactions')
  async listByContract(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ContractPaymentTransactionsQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ContractPaymentTransactionsResponseDto> {
    return ContractPaymentTransactionsResponseDto.from(
      await this.payments.listByContract(id, actor, query.status),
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
