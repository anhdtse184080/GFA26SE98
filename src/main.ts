import type { INestApplicationContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { Server, ServerOptions } from 'socket.io';
import { AppModule } from './app.module.js';
import type { EnvironmentVariables } from './config/env.validation.js';
import { setupSwagger } from './config/swagger.js';

/** socket.io (chat) dùng cùng CORS với HTTP; decorator gateway chạy trước khi `.env` được nạp nên cấu hình ở đây. */
class CorsIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly origin: string,
  ) {
    super(app);
  }

  override createIOServer(
    port: number | undefined,
    options?: ServerOptions,
  ): Server {
    return super.createIOServer(port, {
      ...options,
      cors: { origin: this.origin, credentials: true },
    } as ServerOptions);
  }
}

async function bootstrap() {
  // ValidationPipe và DomainExceptionFilter đăng ký toàn cục trong CommonModule (APP_PIPE, APP_FILTER).
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();

  const config =
    app.get<ConfigService<EnvironmentVariables, true>>(ConfigService);
  const frontendUrl = config.get('FRONTEND_URL', { infer: true });
  app.enableCors({ origin: frontendUrl, credentials: true });
  app.useWebSocketAdapter(new CorsIoAdapter(app, frontendUrl));
  if (config.get('SWAGGER_ENABLED', { infer: true })) {
    setupSwagger(app);
  }
  await app.listen(config.get('PORT', { infer: true }));
}
await bootstrap();
