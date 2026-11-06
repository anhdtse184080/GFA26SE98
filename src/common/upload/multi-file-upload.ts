import {
  type CallHandler,
  type ExecutionContext,
  mixin,
  type NestInterceptor,
  PayloadTooLargeException,
  type Type,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';
import type { DomainError } from '../errors/index.js';
import type { UploadedFileData } from './single-file-upload.js';

/** Các file multipart theo tên field (`@UploadedFiles()` của `FileFieldsInterceptor`); field không gửi → không có key. */
export type UploadedFileFields = Partial<Record<string, UploadedFileData[]>>;

/**
 * Nhận nhiều file theo field (`fields`: tên field → số file tối đa), giữ trong bộ nhớ, mỗi file tối đa `maxBytes`.
 * Vượt giới hạn dung lượng → `tooLarge()` (lỗi domain của module) thay cho 413 mặc định.
 * Sai tên field / quá số file → 400. Thiếu file do service kiểm tra.
 */
export function MultiFileUpload(
  fields: Readonly<Record<string, number>>,
  maxBytes: number,
  tooLarge: () => DomainError,
): Type<NestInterceptor> {
  const entries = Object.entries(fields);
  const Base = FileFieldsInterceptor(
    entries.map(([name, maxCount]) => ({ name, maxCount })),
    {
      limits: {
        fileSize: maxBytes,
        files: entries.reduce((sum, [, n]) => sum + n, 0),
      },
    },
  );

  class MultiFileUploadInterceptor extends Base {
    override async intercept(
      context: ExecutionContext,
      next: CallHandler,
    ): Promise<Observable<unknown>> {
      try {
        return await super.intercept(context, next);
      } catch (error) {
        if (error instanceof PayloadTooLargeException) throw tooLarge();
        throw error;
      }
    }
  }
  return mixin(MultiFileUploadInterceptor);
}
