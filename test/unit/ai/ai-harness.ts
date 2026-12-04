import { randomUUID } from 'node:crypto';
import { AiComboBuilderService } from '../../../src/modules/ai/ai-combo-builder.service.js';
import { AiConversationsRepository } from '../../../src/modules/ai/ai-conversations.repository.js';
import { AiGenerationsRepository } from '../../../src/modules/ai/ai-generations.repository.js';
import { AiImagesService } from '../../../src/modules/ai/ai-images.service.js';
import { AiKnowledgeDocumentsService } from '../../../src/modules/ai/ai-knowledge-documents.service.js';
import { AiKnowledgeService } from '../../../src/modules/ai/ai-knowledge.service.js';
import { AiRecommendationsRepository } from '../../../src/modules/ai/ai-recommendations.repository.js';
import { AiRecommendationsService } from '../../../src/modules/ai/ai-recommendations.service.js';
import { AiService } from '../../../src/modules/ai/ai.service.js';
import { AiConversation } from '../../../src/modules/ai/entities/ai-conversation.entity.js';
import { AiGeneration } from '../../../src/modules/ai/entities/ai-generation.entity.js';
import { AiMessage } from '../../../src/modules/ai/entities/ai-message.entity.js';
import { AiRecommendation } from '../../../src/modules/ai/entities/ai-recommendation.entity.js';
import { PromptTemplate } from '../../../src/modules/ai/entities/prompt-template.entity.js';
import { KnowledgeChunksRepository } from '../../../src/modules/ai/knowledge-chunks.repository.js';
import { PromptTemplatesRepository } from '../../../src/modules/ai/prompt-templates.repository.js';
import { DesignStylesService } from '../../../src/modules/design-styles/design-styles.service.js';
import type { Product } from '../../../src/modules/products/entities/product.entity.js';
import { SiteSurveysService } from '../../../src/modules/site-surveys/site-surveys.service.js';
import {
  build,
  FakeAiChatModel,
  FakeAiImageEditor,
  FakeImagePreviewRenderer,
  FakeTextEmbedder,
  fakeConfig,
  mockOf,
} from '../../helpers/index.js';
import { createDesignsHarness } from '../designs/designs-harness.js';

/**
 * Module ai: AiService, AiRecommendationsService, AiComboBuilderService, AiKnowledgeService thật trên harness designs
 * (dự án, hợp đồng, version, sản phẩm trong bộ nhớ). Model chat / embedder giả; KnowledgeChunksRepository (SQL lai
 * BM25 + vector) là mock trả chunk theo cấu hình; AiKnowledgeDocumentsService mock (văn bản nguồn đơn giản).
 */
export async function createAiHarness(
  options: Parameters<typeof createDesignsHarness>[0] = {},
) {
  const h = await createDesignsHarness(options);

  // ---------- Hạn mức AI (cột ai_generation_used, tăng / giảm có điều kiện trong SQL) ----------
  h.projectsRepo.incrementAiGenerationUsed.mockImplementation((projectId: string) => {
    const p = h.projectStore.get(projectId)!;
    if (p.aiGenerationUsed >= p.aiGenerationLimit) return Promise.resolve(null);
    p.aiGenerationUsed += 1;
    return Promise.resolve({ used: p.aiGenerationUsed, limit: p.aiGenerationLimit });
  });
  h.projectsRepo.decrementAiGenerationUsed.mockImplementation((projectId: string) => {
    const p = h.projectStore.get(projectId)!;
    p.aiGenerationUsed = Math.max(0, p.aiGenerationUsed - 1);
    return Promise.resolve();
  });

  // ---------- Sản phẩm chọn được (điều kiện SQL: ACTIVE) ----------
  const choosable = (ids?: readonly string[]) =>
    [...h.productStore.values()].filter(
      (p) => p.status === 'ACTIVE' && (!ids || ids.includes(p.id)),
    );
  h.products.findChoosableWithDetails.mockImplementation((ids?: readonly string[]) =>
    Promise.resolve(choosable(ids)),
  );
  h.products.findChoosablePriceMedians.mockImplementation((categoryIds: readonly string[]) => {
    const medians = new Map<string, string>();
    for (const c of categoryIds) {
      const prices = choosable()
        .filter((p) => p.categoryId === c)
        .map((p) => Number(p.price))
        .sort((a, b) => a - b);
      if (prices.length) medians.set(c, prices[Math.floor(prices.length / 2)].toFixed(2));
    }
    return Promise.resolve(medians);
  });
  h.products.searchChoosableByCategory.mockImplementation((categoryId: string, page) => {
    const items = choosable().filter((p) => p.categoryId === categoryId);
    return Promise.resolve({ items, total: items.length, page: page.page, limit: page.limit });
  });

  // ---------- RAG ----------
  const embedder = new FakeTextEmbedder();
  const chunks = mockOf(KnowledgeChunksRepository);
  /** Kết quả tìm lai (BM25 + vector, đã xếp RRF trong SQL) theo mã danh mục ('' = không lọc): sourceId + score. */
  const productHits = new Map<string, { sourceId: string; score: number }[]>();
  chunks.searchProducts.mockImplementation((_q, _e, filter: { categoryCode?: string }) =>
    Promise.resolve(
      (productHits.get(filter.categoryCode ?? '') ?? []).map((hit) => ({
        ...hit,
        chunkText: `chunk ${hit.sourceId}`,
      })) as never,
    ),
  );
  chunks.searchStyleGuides.mockResolvedValue([]);
  chunks.findProductFeatures.mockResolvedValue([]);
  chunks.findContentHashes.mockResolvedValue(new Map());
  chunks.replaceForSource.mockResolvedValue(undefined as never);
  chunks.deleteSource.mockResolvedValue(undefined as never);
  chunks.deleteSourcesNotIn.mockResolvedValue(0);
  const documents = mockOf(AiKnowledgeDocumentsService);
  Object.defineProperty(documents, 'dictionaryVersion', { value: 'dict-v1' });
  documents.attributeOptions.mockReturnValue(null);
  documents.prepareEnrichment.mockResolvedValue(null);
  documents.productDocument.mockImplementation((p: Product) => ({
    sourceId: p.id,
    text: `${p.name} | ${p.price}`,
    styleId: null,
    metadata: {},
    enrichmentInput: null,
  }) as never);
  const styles = mockOf(DesignStylesService);
  styles.list.mockResolvedValue([]);
  const knowledge = new AiKnowledgeService(
    chunks,
    documents,
    h.products,
    styles,
    h.catalog,
    h.uow,
    embedder,
  );

  // ---------- Lượt AI, prompt, gợi ý, hội thoại ----------
  const model = new FakeAiChatModel();
  const generationStore = new Map<string, AiGeneration>();
  const generations = mockOf(AiGenerationsRepository);
  generations.create.mockImplementation((g) => {
    const created = build(AiGeneration, {
      ...g,
      id: randomUUID(),
      output: null,
      status: 'PENDING',
      errorMessage: null,
      inputTokens: 0,
      outputTokens: 0,
      cost: '0',
      createdAt: h.clock.now(),
      completedAt: null,
    });
    generationStore.set(created.id, created);
    return Promise.resolve(created);
  });
  generations.save.mockImplementation((g) => Promise.resolve(g));
  const templates = mockOf(PromptTemplatesRepository);
  templates.findActiveByCode.mockImplementation((code: string) =>
    Promise.resolve(
      build(PromptTemplate, {
        id: randomUUID(),
        code,
        version: 1,
        purpose: code,
        template: `Prompt ${code}: {{userRole}} | {{projectBrief}} | {{styleKnowledge}} | {{scopeData}} | {{comboData}}`,
        variables: [],
        modelProvider: 'fake',
        modelName: 'fake-model',
        isActive: true,
      }),
    ),
  );
  const recommendationStore = new Map<string, AiRecommendation>();
  const recommendations = mockOf(AiRecommendationsRepository);
  recommendations.create.mockImplementation((r) => {
    const created = build(AiRecommendation, {
      ...r,
      id: randomUUID(),
      acceptedCandidateIndex: null,
      createdAt: h.clock.now(),
    });
    recommendationStore.set(created.id, created);
    return Promise.resolve(created);
  });
  recommendations.findById.mockImplementation((id: string) =>
    Promise.resolve(recommendationStore.get(id) ?? null),
  );
  recommendations.findByIds.mockImplementation((ids: readonly string[]) =>
    Promise.resolve(ids.flatMap((id) => recommendationStore.get(id) ?? [])),
  );
  recommendations.save.mockImplementation((r) => Promise.resolve(r));

  const conversationStore = new Map<string, AiConversation>();
  const messageStore: AiMessage[] = [];
  const conversations = mockOf(AiConversationsRepository);
  conversations.create.mockImplementation((c) => {
    const created = build(AiConversation, {
      ...c,
      id: randomUUID(),
      createdAt: h.clock.now(),
      updatedAt: h.clock.now(),
    });
    conversationStore.set(created.id, created);
    return Promise.resolve(created);
  });
  conversations.findById.mockImplementation((id: string) =>
    Promise.resolve(conversationStore.get(id) ?? null),
  );
  conversations.save.mockImplementation((c) => Promise.resolve(c));
  conversations.findPageByCreator.mockImplementation((projectId: string, createdBy: string, page) => {
    const items = [...conversationStore.values()].filter(
      (c) => c.projectId === projectId && c.createdBy === createdBy,
    );
    return Promise.resolve({ items, total: items.length, page: page.page, limit: page.limit });
  });
  conversations.createMessage.mockImplementation((m) => {
    const created = build(AiMessage, { ...m, id: randomUUID(), createdAt: h.clock.now() });
    messageStore.push(created);
    return Promise.resolve(created);
  });
  conversations.findRecentMessages.mockImplementation((conversationId: string) =>
    Promise.resolve(messageStore.filter((m) => m.conversationId === conversationId)),
  );

  const siteSurveys = mockOf(SiteSurveysService);
  siteSurveys.findConfirmedSurveyNotes.mockResolvedValue(null);
  const config = fakeConfig();

  const builder = new AiComboBuilderService(knowledge, h.projects, h.products, model);
  const imageEditor = new FakeAiImageEditor();
  const imagePreview = new FakeImagePreviewRenderer();
  const images = new AiImagesService(
    conversations,
    generations,
    templates,
    h.projects,
    styles,
    h.uow,
    imageEditor,
    h.storage,
    imagePreview,
    h.clock,
    config,
  );
  const ai = new AiService(
    conversations,
    generations,
    templates,
    knowledge,
    images,
    h.projects,
    siteSurveys,
    h.uow,
    model,
    h.clock,
    config,
  );
  const recommender = new AiRecommendationsService(
    recommendations,
    generations,
    templates,
    knowledge,
    builder,
    h.designs,
    h.projects,
    h.contracts,
    h.products,
    siteSurveys,
    h.uow,
    model,
    h.clock,
    config,
  );

  return {
    ...h,
    embedder,
    chunks,
    documents,
    knowledge,
    model,
    generations,
    generationStore,
    templates,
    recommendations,
    recommendationStore,
    conversations,
    conversationStore,
    messageStore,
    siteSurveys,
    builder,
    imageEditor,
    imagePreview,
    images,
    ai,
    recommender,
    /** Cấu hình kết quả tìm lai (đã xếp RRF) mà repository trả. */
    setProductHits: (categoryCode: string, hits: { sourceId: string; score: number }[]) => {
      productHits.set(categoryCode, hits);
    },
  };
}

/** Đọc hết luồng SSE của một câu trả lời. */
export async function drain<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const e of stream) events.push(e);
  return events;
}
