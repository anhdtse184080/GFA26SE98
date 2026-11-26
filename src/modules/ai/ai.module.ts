import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CatalogModule } from '../catalog/catalog.module.js';
import { DesignStylesModule } from '../design-styles/design-styles.module.js';
import { ProductsModule } from '../products/products.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { AiConversationsRepository } from './ai-conversations.repository.js';
import { AiGenerationsRepository } from './ai-generations.repository.js';
import { AiKnowledgeDocumentsService } from './ai-knowledge-documents.service.js';
import { AiKnowledgeService } from './ai-knowledge.service.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { AiConversation } from './entities/ai-conversation.entity.js';
import { AiGeneration } from './entities/ai-generation.entity.js';
import { AiMessage } from './entities/ai-message.entity.js';
import { KnowledgeChunk } from './entities/knowledge-chunk.entity.js';
import { PromptTemplate } from './entities/prompt-template.entity.js';
import { KnowledgeChunksRepository } from './knowledge-chunks.repository.js';
import { PromptTemplatesRepository } from './prompt-templates.repository.js';

/**
 * Chat AI + RAG (DB_CONTEXT §4.7, v20): `ai_conversations`, `ai_messages`, `ai_generations`, `knowledge_chunks`,
 * `prompt_templates`. Phụ thuộc `projects` (quyền xem, hạn mức AI, bối cảnh dự án), `products` / `catalog` /
 * `design-styles` (nguồn index RAG, kết quả tool). Nghe event `product.changed`, `design-style.changed` để index lại.
 * `AiKnowledgeService` export cho script `npm run ai:index`.
 * Tách 3 service: hội thoại + stream (`AiService`), index / tìm RAG lai (`AiKnowledgeService`) và dựng tài liệu RAG:
 * từ điển thuộc tính `ai-knowledge/attribute-dictionary.md`, LLM làm giàu chunk sản phẩm (`AiKnowledgeDocumentsService`).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      PromptTemplate,
      AiGeneration,
      KnowledgeChunk,
      AiConversation,
      AiMessage,
    ]),
    ProjectsModule,
    ProductsModule,
    CatalogModule,
    DesignStylesModule,
  ],
  controllers: [AiController],
  providers: [
    AiService,
    AiKnowledgeService,
    AiKnowledgeDocumentsService,
    AiConversationsRepository,
    AiGenerationsRepository,
    KnowledgeChunksRepository,
    PromptTemplatesRepository,
  ],
  exports: [AiKnowledgeService],
})
export class AiModule {}
