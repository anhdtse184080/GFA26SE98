import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import type { EnvironmentVariables } from '../config/env.validation.js';
import { BcryptPasswordHasher } from '../infrastructure/bcrypt-password-hasher.js';
import { DxfCadFiles } from '../infrastructure/dxf-cad-files.js';
import {
  decodeGcsCredentials,
  GcsFileStorage,
} from '../infrastructure/gcs-file-storage.js';
import { createMailer } from '../infrastructure/mail/create-mailer.js';
import { OpenAiChatModel } from '../infrastructure/openai-chat-model.js';
import { OpenAiImageEditor } from '../infrastructure/openai-image-editor.js';
import { OpenAiTextEmbedder } from '../infrastructure/openai-text-embedder.js';
import { PayosPaymentGateway } from '../infrastructure/payos-payment-gateway.js';
import { PdfLibContractRenderer } from '../infrastructure/pdf/pdf-lib-contract-renderer.js';
import { PdfLibQuotationRenderer } from '../infrastructure/pdf/pdf-lib-quotation-renderer.js';
import { SharpImagePreviewRenderer } from '../infrastructure/sharp-image-preview-renderer.js';
import { SystemClock } from '../infrastructure/system-clock.js';
import { DomainExceptionFilter } from './filters/domain-exception.filter.js';
import { AI_CHAT_MODEL } from './ports/ai-chat-model.js';
import { AI_IMAGE_EDITOR } from './ports/ai-image-editor.js';
import { CAD_FILES } from './ports/cad-files.js';
import { CLOCK } from './ports/clock.js';
import { CONTRACT_PDF_RENDERER } from './ports/contract-pdf-renderer.js';
import { FILE_STORAGE } from './ports/file-storage.js';
import { IMAGE_PREVIEW_RENDERER } from './ports/image-preview-renderer.js';
import { MAILER } from './ports/mailer.js';
import { PASSWORD_HASHER } from './ports/password-hasher.js';
import { PAYMENT_GATEWAY } from './ports/payment-gateway.js';
import { QUOTATION_PDF_RENDERER } from './ports/quotation-pdf-renderer.js';
import { TEXT_EMBEDDER } from './ports/text-embedder.js';
import { createValidationPipe } from './validation/validation.pipe.js';

@Global()
@Module({
  providers: [
    { provide: PASSWORD_HASHER, useFactory: () => new BcryptPasswordHasher() },
    { provide: CLOCK, useClass: SystemClock },
    { provide: CONTRACT_PDF_RENDERER, useClass: PdfLibContractRenderer },
    { provide: QUOTATION_PDF_RENDERER, useClass: PdfLibQuotationRenderer },
    { provide: IMAGE_PREVIEW_RENDERER, useClass: SharpImagePreviewRenderer },
    {
      provide: MAILER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) =>
        createMailer({
          MAIL_DRIVER: config.get('MAIL_DRIVER', { infer: true }),
          MAIL_HOST: config.get('MAIL_HOST', { infer: true }),
          MAIL_PORT: config.get('MAIL_PORT', { infer: true }),
          MAIL_SECURE: config.get('MAIL_SECURE', { infer: true }),
          MAIL_USER: config.get('MAIL_USER', { infer: true }),
          MAIL_PASSWORD: config.get('MAIL_PASSWORD', { infer: true }),
          MAIL_FROM: config.get('MAIL_FROM', { infer: true }),
        }),
    },
    {
      provide: FILE_STORAGE,
      inject: [ConfigService],
      // validateEnv đã kiểm tra GCS_CREDENTIALS_BASE64 giải mã được.
      useFactory: (config: ConfigService<EnvironmentVariables, true>) =>
        new GcsFileStorage(
          config.get('GCS_BUCKET', { infer: true }),
          decodeGcsCredentials(
            config.get('GCS_CREDENTIALS_BASE64', { infer: true }),
          )!,
        ),
    },
    { provide: CAD_FILES, useClass: DxfCadFiles },
    {
      provide: PAYMENT_GATEWAY,
      inject: [ConfigService],
      // Thiếu một trong ba khóa → gateway "chưa cấu hình", app vẫn khởi động.
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => {
        const clientId = config.get('PAYOS_CLIENT_ID', { infer: true });
        const apiKey = config.get('PAYOS_API_KEY', { infer: true });
        const checksumKey = config.get('PAYOS_CHECKSUM_KEY', { infer: true });
        return new PayosPaymentGateway(
          clientId && apiKey && checksumKey
            ? { clientId, apiKey, checksumKey }
            : null,
        );
      },
    },
    {
      provide: AI_CHAT_MODEL,
      inject: [ConfigService],
      // Thiếu OPENAI_API_KEY → model "chưa cấu hình", app vẫn khởi động (gửi tin AI trả 503).
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => {
        const apiKey = config.get('OPENAI_API_KEY', { infer: true });
        return new OpenAiChatModel(
          apiKey
            ? {
                apiKey,
                model: config.get('OPENAI_CHAT_MODEL', { infer: true }),
                reasoningEffort:
                  config.get('OPENAI_CHAT_REASONING_EFFORT', { infer: true }) ??
                  null,
              }
            : null,
        );
      },
    },
    {
      provide: AI_IMAGE_EDITOR,
      inject: [ConfigService],
      // Thiếu OPENAI_API_KEY → "chưa cấu hình", gửi ảnh trong chat AI trả 503.
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => {
        const apiKey = config.get('OPENAI_API_KEY', { infer: true });
        return new OpenAiImageEditor(
          apiKey
            ? {
                apiKey,
                model: config.get('OPENAI_IMAGE_MODEL', { infer: true }),
                quality: config.get('OPENAI_IMAGE_QUALITY', { infer: true }),
                inputFidelity:
                  config.get('OPENAI_IMAGE_INPUT_FIDELITY', { infer: true }) ??
                  null,
              }
            : null,
        );
      },
    },
    {
      provide: TEXT_EMBEDDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => {
        const apiKey = config.get('OPENAI_API_KEY', { infer: true });
        return new OpenAiTextEmbedder(
          apiKey
            ? {
                apiKey,
                model: config.get('OPENAI_EMBEDDING_MODEL', { infer: true }),
              }
            : null,
        );
      },
    },
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
    { provide: APP_PIPE, useFactory: createValidationPipe },
  ],
  exports: [
    PASSWORD_HASHER,
    CLOCK,
    MAILER,
    FILE_STORAGE,
    CAD_FILES,
    CONTRACT_PDF_RENDERER,
    QUOTATION_PDF_RENDERER,
    IMAGE_PREVIEW_RENDERER,
    PAYMENT_GATEWAY,
    AI_CHAT_MODEL,
    AI_IMAGE_EDITOR,
    TEXT_EMBEDDER,
  ],
})
export class CommonModule {}
