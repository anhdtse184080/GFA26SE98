import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto.js';
import {
  PAYMENT_TRANSACTION_STATUSES,
  type PaymentTransactionStatus,
} from '../entities/payment-transaction.entity.js';

/** `GET /contracts/:id/payment-transactions?status=` */
export class ContractPaymentTransactionsQueryDto {
  @IsOptional()
  @IsIn(PAYMENT_TRANSACTION_STATUSES)
  status?: PaymentTransactionStatus;
}

/** `GET /payment-transactions?status=&projectId=&page=&limit=` */
export class ListPaymentTransactionsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(PAYMENT_TRANSACTION_STATUSES)
  status?: PaymentTransactionStatus;

  @IsOptional()
  @IsUUID()
  projectId?: string;
}
