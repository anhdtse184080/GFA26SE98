import 'reflect-metadata';
import type { FieldError } from '../../src/common/errors/index.js';
import { RequestValidationError } from '../../src/common/errors/index.js';
import { createValidationPipe } from '../../src/common/validation/validation.pipe.js';

/**
 * Chạy body qua đúng ValidationPipe toàn cục của app (whitelist, forbidNonWhitelisted, transform).
 * Hợp lệ → `{ ok: true, value }`; sai → `{ ok: false, fields }` (tương đương HTTP 400 VALIDATION_ERROR).
 */
export async function validateBody<T>(
  dto: new () => T,
  body: unknown,
): Promise<{ ok: true; value: T } | { ok: false; fields: FieldError[] }> {
  const pipe = createValidationPipe();
  try {
    const value = (await pipe.transform(body, {
      type: 'body',
      metatype: dto,
    })) as T;
    return { ok: true, value };
  } catch (error) {
    if (error instanceof RequestValidationError) {
      return {
        ok: false,
        fields: (error.details as { fields: FieldError[] }).fields,
      };
    }
    throw error;
  }
}

/** Như `validateBody` cho query string. */
export async function validateQuery<T>(
  dto: new () => T,
  query: unknown,
): Promise<{ ok: true; value: T } | { ok: false; fields: FieldError[] }> {
  const pipe = createValidationPipe();
  try {
    const value = (await pipe.transform(query, {
      type: 'query',
      metatype: dto,
    })) as T;
    return { ok: true, value };
  } catch (error) {
    if (error instanceof RequestValidationError) {
      return {
        ok: false,
        fields: (error.details as { fields: FieldError[] }).fields,
      };
    }
    throw error;
  }
}

/** Danh sách tên field bị lỗi. */
export function invalidFields(result: {
  ok: boolean;
  fields?: FieldError[];
}): string[] {
  return result.ok ? [] : (result.fields ?? []).map((f) => f.field);
}
