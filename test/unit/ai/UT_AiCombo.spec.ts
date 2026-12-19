import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ServiceUnavailableError,
} from '../../../src/common/errors/index.js';
import type { RecommendInput } from '../../../src/modules/ai/ai-combo-builder.service.js';
import { RECOMMENDATIONS_REFERENCED_EVENT } from '../../../src/modules/designs/entities/product-selection.entity.js';
import type { Product } from '../../../src/modules/products/entities/product.entity.js';
import { caught, uuid } from '../../helpers/index.js';
import { createAiHarness } from './ai-harness.js';

/**
 * Bản RENDER_3D hiện tại, phòng khách có 1 sofa (danh mục SOFA) và 1 bàn trà (danh mục TABLE), chưa chọn đồ.
 * Mỗi danh mục 3 sản phẩm ACTIVE vừa kích thước; RAG trả cả 3 theo thứ tự điểm.
 */
async function setup() {
  const h = await createAiHarness({ projectStatus: 'PRODUCT_SELECTION' });
  h.milestone('LAYOUT_2D').status = 'PAID';
  const room = h.roomIdByFloor.get(h.floors[0].id)!;
  const sofaCat = uuid();
  const tableCat = uuid();
  const v1 = h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT' });
  const sofa = h.addElement(v1, {
    categoryId: sofaCat,
    category: { id: sofaCat, code: 'SOFA', name: 'Sofa' } as never,
    blockName: 'SOFA-01',
    dxfHandle: 'S1',
  });
  const table = h.addElement(v1, {
    categoryId: tableCat,
    category: { id: tableCat, code: 'TABLE', name: 'Bàn trà' } as never,
    blockName: 'TABLE-01',
    dxfHandle: 'T1',
    widthMm: 1200,
    depthMm: 800,
  });
  const make = (categoryId: string, name: string, price: string, dims: Partial<Product> = {}) =>
    h.addProduct({ categoryId, name, price, blockCode: name, ...dims } as never);
  const sofas = [
    make(sofaCat, 'SOFA-A', '10000000.00'),
    make(sofaCat, 'SOFA-B', '15000000.00'),
    make(sofaCat, 'SOFA-C', '20000000.00'),
  ];
  const tables = [
    make(tableCat, 'TABLE-A', '3000000.00', { widthMm: 1200, depthMm: 800, heightMm: 450 } as never),
    make(tableCat, 'TABLE-B', '5000000.00', { widthMm: 1100, depthMm: 700, heightMm: 450 } as never),
    make(tableCat, 'TABLE-C', '8000000.00', { widthMm: 1000, depthMm: 600, heightMm: 450 } as never),
  ];
  h.setProductHits('SOFA', sofas.map((p, i) => ({ sourceId: p.id, score: 1 - i * 0.1 })));
  h.setProductHits('TABLE', tables.map((p, i) => ({ sourceId: p.id, score: 1 - i * 0.1 })));
  h.model.reply = JSON.stringify({
    ranking: [0, 1, 2],
    reasons: [
      { index: 0, reason: 'Cân bằng giá và phong cách.' },
      { index: 1, reason: 'Tiết kiệm nhất.' },
      { index: 2, reason: 'Nâng cấp chất liệu.' },
    ],
  });
  const input = (overrides: Partial<RecommendInput> = {}): RecommendInput => ({
    roomId: room,
    elementIds: [],
    includeChosen: false,
    note: null,
    budgetMax: null,
    ...overrides,
  });
  return { h, v1, sofa, table, sofas, tables, input, room };
}

const productIdsOf = (candidates: { items: { productId: string }[] }[]) =>
  candidates.flatMap((c) => c.items.map((i) => i.productId));

describe('UT_AiCombo', () => {
  it('UT_AiCombo UTCID01 - còn lượt AI, provider trả kết quả → tối đa 3 combo chỉ gồm sản phẩm ACTIVE đúng danh mục; dùng 1 lượt', async () => {
    const { h, v1, sofa, table, sofas, tables, input } = await setup();

    const created = await h.recommender.recommend(v1.id, h.asLead, input());

    const candidates = created.recommendation.candidates;
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.length).toBeLessThanOrEqual(3);
    for (const c of candidates) {
      const sofaItem = c.items.find((i) => i.elementIds.includes(sofa.id))!;
      const tableItem = c.items.find((i) => i.elementIds.includes(table.id))!;
      expect(sofas.map((p) => p.id)).toContain(sofaItem.productId);
      expect(tables.map((p) => p.id)).toContain(tableItem.productId);
    }
    expect(candidates[0].reason).toBe('Cân bằng giá và phong cách.');
    expect(created.quota.used).toBe(1);
    expect(h.project.aiGenerationUsed).toBe(1);
    const generation = [...h.generationStore.values()][0];
    expect(generation).toMatchObject({ type: 'PRODUCT_RECOMMENDATION', status: 'SUCCESS' });
    expect(created.recommendation.generationId).toBe(generation.id);
  });

  it('UT_AiCombo UTCID02 - RAG trả sản phẩm INACTIVE hoặc không còn tồn tại → bị loại khỏi combo', async () => {
    const { h, v1, sofas, input } = await setup();
    const inactive = h.addProduct({ categoryId: sofas[0].categoryId, name: 'SOFA-OLD', status: 'INACTIVE', blockCode: 'X' } as never);
    const unknownId = uuid();
    h.setProductHits('SOFA', [
      { sourceId: inactive.id, score: 1 },
      { sourceId: unknownId, score: 0.95 },
      { sourceId: sofas[0].id, score: 0.9 },
      { sourceId: sofas[1].id, score: 0.8 },
    ]);

    const created = await h.recommender.recommend(v1.id, h.asLead, input());

    const used = productIdsOf(created.recommendation.candidates);
    expect(used).not.toContain(inactive.id);
    expect(used).not.toContain(unknownId);
    expect(used.every((id) => h.productStore.get(id)?.status === 'ACTIVE')).toBe(true);
    // Thiếu ứng viên hợp lệ (< 3) → bù từ catalog: SOFA-C có thể xuất hiện.
    expect(h.products.searchChoosableByCategory).toHaveBeenCalledWith(sofas[0].categoryId, expect.anything());
  });

  it('UT_AiCombo UTCID03 - combo vượt ngân sách còn lại → combo được đánh dấu withinBudget = false (không bị lọc)', async () => {
    const { h, v1, input } = await setup();
    const created = await h.recommender.recommend(v1.id, h.asLead, input({ budgetMax: '1000000.00' }));

    expect(created.recommendation.constraints).toMatchObject({ scopeBudget: '1000000.00', budgetSource: 'REQUEST' });
    expect(created.recommendation.candidates.length).toBeGreaterThan(0);
    expect(created.recommendation.candidates.every((c) => c.withinBudget === false)).toBe(true);

    // Ngân sách đủ → có combo trong ngân sách.
    const roomy = await h.recommender.recommend(v1.id, h.asLead, input({ budgetMax: '100000000.00' }));
    expect(roomy.recommendation.candidates.some((c) => c.withinBudget)).toBe(true);
  });

  it('UT_AiCombo UTCID04 - lượt AI còn lại = 0 → BusinessRuleError AI_QUOTA_EXCEEDED', async () => {
    const { h, v1, input } = await setup();
    h.project.aiGenerationUsed = h.project.aiGenerationLimit;
    const error = await caught(h.recommender.recommend(v1.id, h.asLead, input()));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('AI_QUOTA_EXCEEDED');
    expect(h.model.turns).toHaveLength(0);
    expect(h.generationStore.size).toBe(0);
  });

  it('UT_AiCombo UTCID05 - AI provider lỗi / timeout → trả lại lượt (code thật: LLM lỗi vẫn trả combo với lý do mẫu, không ném lỗi; chỉ lỗi tìm ứng viên mới ném ServiceUnavailableError AI_PROVIDER_ERROR)', async () => {
    const { h, v1, input } = await setup();
    h.model.mode = 'error';

    const created = await h.recommender.recommend(v1.id, h.asLead, input());

    // Excel: ServiceUnavailableError. Code thật: không ném, lượt được trả, generation FAILED, lý do theo mẫu.
    expect(created.quota.used).toBe(0);
    expect(h.project.aiGenerationUsed).toBe(0);
    expect([...h.generationStore.values()][0]).toMatchObject({ status: 'FAILED' });
    expect(created.recommendation.generationId).toBeNull();
    expect(created.recommendation.candidates[0].reason.length).toBeGreaterThan(0);

    // Embedding / RAG lỗi (trước khi giữ lượt) → ServiceUnavailableError, không tính lượt.
    h.embedder.mode = 'error';
    const error = await caught(h.recommender.recommend(v1.id, h.asLead, input()));
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(error.code).toBe('AI_PROVIDER_ERROR');
    expect(h.project.aiGenerationUsed).toBe(0);
  });

  it('UT_AiCombo UTCID06 - áp dụng combo → lựa chọn của nháp / bản mới cập nhật trong một bước', async () => {
    const { h, v1, sofa, table, input } = await setup();
    h.events.on(RECOMMENDATIONS_REFERENCED_EVENT, (e) => h.recommender.validateReferences(e));
    const created = await h.recommender.recommend(v1.id, h.asLead, input());

    const accepted = await h.recommender.accept(created.recommendation.id, h.asLead, 0);

    expect(accepted.recommendation.acceptedCandidateIndex).toBe(0);
    expect(accepted.unavailableProductIds).toEqual([]);
    expect(accepted.selections.map((s) => s.elementId).sort()).toEqual([sofa.id, table.id].sort());

    // Lưu một lần với recommendationId → bản mới có đủ lựa chọn của combo.
    const saved = await h.designProducts.saveEdit(v1.id, h.asLead, {
      title: 'Áp dụng combo AI',
      description: null,
      revisionType: 'MINOR',
      selections: accepted.selections.map((s) => ({ ...s, recommendationId: created.recommendation.id })),
      overrides: [],
      chooseAllRemaining: false,
      addressedCommentIds: [],
      roomDraftIds: [],
      overBudgetReason: null,
    });
    const chosen = Object.fromEntries(saved.elements.map((e) => [e.dxfHandle, e.selection?.productId]));
    for (const s of accepted.selections) {
      const handle = s.elementId === sofa.id ? 'S1' : 'T1';
      expect(chosen[handle]).toBe(s.productId);
    }
    expect(saved.elements.every((e) => e.selection?.recommendationId === created.recommendation.id)).toBe(true);
  });
});
