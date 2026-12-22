import { applyDecorators } from '@nestjs/common';
import { IsISO8601, Matches } from 'class-validator';

/** Ngày dạng `YYYY-MM-DD`. */
export const DATE_ONLY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/**
 * Ngày `YYYY-MM-DD` có thật trên lịch: `2027-02-30`, `2027-04-31` bị chặn ở đây (400) thay vì để PostgreSQL
 * từ chối khi ghi (500).
 */
export function IsDateOnly(field: string): PropertyDecorator {
  return applyDecorators(
    Matches(DATE_ONLY_PATTERN, { message: `${field} phải có dạng YYYY-MM-DD` }),
    IsISO8601({ strict: true }, { message: `${field} không phải ngày có thật` }),
  );
}
