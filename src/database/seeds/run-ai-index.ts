// Chạy: `npm run ai:index` (trên bản build trong dist/). Index lại kho tri thức RAG (`knowledge_chunks`): phong cách
// đang hoạt động + sản phẩm chọn được; nguồn không đổi nội dung thì không gọi OpenAI. Cần `OPENAI_API_KEY`.
// Sau đó sản phẩm / phong cách sửa trên hệ thống tự được index lại (event), không phải chạy lại script này.
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../app.module.js';
import { AiKnowledgeService } from '../../modules/ai/ai-knowledge.service.js';

const app = await NestFactory.createApplicationContext(AppModule, {
  logger: ['error', 'warn'],
});
try {
  const result = await app
    .get(AiKnowledgeService, { strict: false })
    .reindexAll();
  for (const [name, r] of Object.entries(result)) {
    console.log(
      `[ai:index] ${name}: ${r.indexed} index mới, ${r.unchanged} không đổi, ${r.removed} chunk bị xóa`,
    );
  }
} catch (error) {
  console.error(
    `[ai:index] Lỗi: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  await app.close();
}
