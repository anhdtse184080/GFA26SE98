import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CatalogModule } from '../catalog/catalog.module.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { DesignStylesModule } from '../design-styles/design-styles.module.js';
import { DesignsModule } from '../designs/designs.module.js';
import { ProductsModule } from '../products/products.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { SiteSurveysModule } from '../site-surveys/site-surveys.module.js';
import { AiComboBuilderService } from './ai-combo-builder.service.js';
import { AiConversationsRepository } from './ai-conversations.repository.js';
import { AiGenerationsRepository } from './ai-generations.repository.js';
import { AiImagesService } from './ai-images.service.js';
import { AiKnowledgeDocumentsService } from './ai-knowledge-documents.service.js';
import { AiKnowledgeService } from './ai-knowledge.service.js';
import { AiRecommendationsRepository } from './ai-recommendations.repository.js';
import { AiRecommendationsService } from './ai-recommendations.service.js';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { AiConversation } from './entities/ai-conversation.entity.js';
import { AiGeneration } from './entities/ai-generation.entity.js';
import { AiMessage } from './entities/ai-message.entity.js';
import { AiRecommendation } from './entities/ai-recommendation.entity.js';
import { KnowledgeChunk } from './entities/knowledge-chunk.entity.js';
import { PromptTemplate } from './entities/prompt-template.entity.js';
import { KnowledgeChunksRepository } from './knowledge-chunks.repository.js';
import { PromptTemplatesRepository } from './prompt-templates.repository.js';

/**
 * Chat AI + RAG (DB_CONTEXT §4.7, v20): `ai_conversations`, `ai_messages`, `ai_generations`, `knowledge_chunks`,
 * `prompt_templates`. Phụ thuộc `projects` (quyền xem, hạn mức AI, bối cảnh dự án), `products` / `catalog` /
 * `design-styles` (nguồn index RAG, kết quả tool), `site-surveys` (ghi chú khảo sát của Lead trong bối cảnh dự án). Nghe event `product.changed`, `design-style.changed` để index lại.
 * `AiKnowledgeService` export cho script `npm run ai:index`.
 * Tách 5 service: hội thoại + stream (`AiService`), index / tìm RAG lai (`AiKnowledgeService`), dựng tài liệu RAG:
 * từ điển thuộc tính `ai-knowledge/attribute-dictionary.md`, LLM làm giàu chunk sản phẩm (`AiKnowledgeDocumentsService`)
 * và gợi ý combo sản phẩm cho Designer (`AiRecommendationsService` + `AiComboBuilderService` dựng phạm vi / ứng viên / xếp hạng, v22: `ai_recommendations`; phụ thuộc thêm `designs`
 * (món của version, quyền xem), `contracts` (phí thiết kế); nghe event `design.recommendations-referenced`).
 * v23: `AiImagesService`: khách gửi ảnh phòng trong chat AI, AI vẽ lại theo phong cách (`ai_messages.attachments`).
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      PromptTemplate,
      AiGeneration,
      KnowledgeChunk,
      AiConversation,
      AiMessage,
      AiRecommendation,
    ]),
    ProjectsModule,
    ProductsModule,
    CatalogModule,
    DesignStylesModule,
    SiteSurveysModule,
    DesignsModule,
    ContractsModule,
  ],
  controllers: [AiController],
  providers: [
    AiService,
    AiImagesService,
    AiKnowledgeService,
    AiKnowledgeDocumentsService,
    AiRecommendationsService,
    AiComboBuilderService,
    AiConversationsRepository,
    AiRecommendationsRepository,
    AiGenerationsRepository,
    KnowledgeChunksRepository,
    PromptTemplatesRepository,
  ],
  exports: [AiKnowledgeService],
})
export class AiModule {}
