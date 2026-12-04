import { describe, expect, it } from 'vitest';
import { NotFoundError } from '../../../src/common/errors/index.js';
import { KnowledgeChunksRepository } from '../../../src/modules/ai/knowledge-chunks.repository.js';
import { authOf, caught, makeUser, uuid } from '../../helpers/index.js';
import { createAiHarness, drain } from './ai-harness.js';

async function setup() {
  const h = await createAiHarness({ projectStatus: 'IN_DESIGN' });
  h.chunks.searchStyleGuides.mockResolvedValue([
    { sourceId: uuid(), chunkText: 'Japandi: gỗ sáng, tối giản', score: 0.03 },
  ] as never);
  h.model.reply = 'Bạn nên chọn tông gỗ sáng.';
  const conversation = await h.ai.createConversation(h.project.id, h.asCustomer, 'Phong cách');
  return { h, conversation };
}

const signal = () => new AbortController().signal;
/** Tin chữ thường (không ảnh) cho `AiService.startReply`. */
const text = (content: string) => ({ content, file: null, baseImageId: null, styleId: null });

describe('UT_AiChat', () => {
  it('UT_AiChat UTCID01 - người xem được dự án, còn lượt → lưu câu trả lời kèm tư liệu tìm được; dùng 1 lượt', async () => {
    const { h, conversation } = await setup();

    const events = await drain(await h.ai.startReply(conversation.id, h.asCustomer, text('Nên chọn phong cách gì?'), signal()));

    const kinds = events.map((e) => e.event);
    expect(kinds.slice(0, 2)).toEqual(['message', 'status']);
    expect(kinds.at(-1)).toBe('done');
    expect(events.flatMap((e) => (e.event === 'delta' ? [e.data.text] : [])).join('')).toBe('Bạn nên chọn tông gỗ sáng.');
    // Đoạn tư liệu RAG được đưa vào prompt.
    expect(h.model.turns[0].instructions).toContain('Japandi: gỗ sáng, tối giản');
    const done = events.at(-1) as Extract<(typeof events)[number], { event: 'done' }>;
    expect(done.data.message).toMatchObject({ role: 'ASSISTANT', content: 'Bạn nên chọn tông gỗ sáng.' });
    expect(done.data.quota.used).toBe(1);
    expect(h.project.aiGenerationUsed).toBe(1);
    expect(h.messageStore.map((m) => m.role)).toEqual(['USER', 'ASSISTANT']);
    expect([...h.generationStore.values()][0]).toMatchObject({ type: 'CHAT', status: 'SUCCESS' });
  });

  it('UT_AiChat UTCID02 - tìm lai gộp vector và BM25 → chunk xếp theo Reciprocal Rank Fusion (SQL của repository; service giữ thứ tự, bỏ sản phẩm không còn bán)', async () => {
    // Repository thật với executor giả: kiểm câu SQL có 2 nhánh và công thức RRF, kết quả giữ thứ tự DB.
    const queries: { sql: string; params?: unknown[] }[] = [];
    const repo = new KnowledgeChunksRepository({
      manager: {
        query: (sql: string, params?: unknown[]) => {
          queries.push({ sql, params });
          return Promise.resolve(
            params
              ? [
                  { source_id: 'p-2', chunk_text: 'b', score: '0.0325' },
                  { source_id: 'p-1', chunk_text: 'a', score: '0.0164' },
                ]
              : [],
          );
        },
      },
    } as never);
    const found = await repo.searchProducts('sofa da', [0.1, 0.2], { categoryCode: 'SOFA' }, 5);
    const sql = queries.at(-1)!.sql;
    expect(sql).toContain('chunk_text ||| $1'); // BM25 (pg_search)
    expect(sql).toContain('embedding <=> $2::vector'); // vector cosine
    expect(sql).toMatch(/1\.0 \/ \(60 \+ l\.rnk\).*1\.0 \/ \(60 \+ s\.rnk\)/s); // RRF k = 60
    expect(sql).toContain('ORDER BY score DESC');
    expect(queries.at(-1)!.params!.slice(0, 2)).toEqual(['sofa da', '[0.1,0.2]']);
    expect(found).toEqual([
      { sourceId: 'p-2', chunkText: 'b', score: 0.0325 },
      { sourceId: 'p-1', chunkText: 'a', score: 0.0164 },
    ]);

    // Service: giữ thứ tự điểm, bỏ sản phẩm đã ngừng bán.
    const { h } = await setup();
    const a = h.addProduct({ name: 'A' });
    const b = h.addProduct({ name: 'B' });
    const gone = h.addProduct({ name: 'C', status: 'INACTIVE' } as never);
    h.setProductHits('', [
      { sourceId: b.id, score: 0.03 },
      { sourceId: gone.id, score: 0.02 },
      { sourceId: a.id, score: 0.01 },
    ]);
    const products = await h.knowledge.searchProducts('sofa', {}, 5);
    expect(products.map((p) => p.card.id)).toEqual([b.id, a.id]);
  });

  it('UT_AiChat UTCID03 - người không xem được dự án → bị chặn (code thật NotFoundError PROJECT_NOT_FOUND / AI_CONVERSATION_NOT_FOUND, không phải Forbidden)', async () => {
    const { h, conversation } = await setup();
    const outsider = authOf(makeUser('CUSTOMER'));

    const create = await caught(h.ai.createConversation(h.project.id, outsider, null));
    expect(create).toBeInstanceOf(NotFoundError);
    expect(create.code).toBe('PROJECT_NOT_FOUND');

    const reply = await caught(h.ai.startReply(conversation.id, outsider, text('Xin chào'), signal()));
    expect(reply).toBeInstanceOf(NotFoundError);
    expect(reply.code).toBe('AI_CONVERSATION_NOT_FOUND');
    expect(h.project.aiGenerationUsed).toBe(0);
  });

  it('UT_AiChat UTCID04 - còn đúng 1 lượt → trả câu trả lời; hạn mức về 0', async () => {
    const { h, conversation } = await setup();
    h.project.aiGenerationUsed = h.project.aiGenerationLimit - 1;

    const events = await drain(await h.ai.startReply(conversation.id, h.asCustomer, text('Màu sơn?'), signal()));

    const done = events.at(-1)!;
    expect(done.event).toBe('done');
    expect(h.project.aiGenerationUsed).toBe(h.project.aiGenerationLimit);
    expect((done as { data: { quota: { used: number; limit: number } } }).data.quota).toEqual({
      used: h.project.aiGenerationLimit,
      limit: h.project.aiGenerationLimit,
    });
    // Lượt tiếp theo bị chặn.
    const next = await caught(h.ai.startReply(conversation.id, h.asCustomer, text('Nữa?'), signal()));
    expect(next.code).toBe('AI_QUOTA_EXCEEDED');
  });

  it('UT_AiChat UTCID05 - provider lỗi → trả lại lượt (code thật: không ném ServiceUnavailableError mà phát sự kiện error AI_PROVIDER_ERROR trong luồng SSE)', async () => {
    const { h, conversation } = await setup();
    h.model.mode = 'error';

    const events = await drain(await h.ai.startReply(conversation.id, h.asCustomer, text('Câu hỏi'), signal()));

    expect(events.at(-1)).toEqual({
      event: 'error',
      data: { code: 'AI_PROVIDER_ERROR', message: expect.any(String) },
    });
    expect(h.project.aiGenerationUsed).toBe(0);
    expect([...h.generationStore.values()][0].status).toBe('FAILED');
    expect(h.messageStore.map((m) => m.role)).toEqual(['USER']);
  });

  it('UT_AiChat UTCID06 - xem lịch sử hội thoại → chỉ hội thoại của người gọi', async () => {
    const { h, conversation } = await setup();
    await h.ai.createConversation(h.project.id, h.asLead, 'Của designer');

    const page = await h.ai.listConversations(h.project.id, h.asCustomer, { page: 1, limit: 20 });

    expect(page.items.map((c) => c.id)).toEqual([conversation.id]);
    expect(page.quota).toEqual({ used: 0, limit: h.project.aiGenerationLimit });
    // Hội thoại của người khác → 404.
    const lead = [...h.conversationStore.values()].find((c) => c.createdBy === h.lead.id)!;
    const error = await caught(h.ai.getConversation(lead.id, h.asCustomer));
    expect(error.code).toBe('AI_CONVERSATION_NOT_FOUND');
  });

  // ---------- UTCID bổ sung (tăng coverage) ----------

  it('UT_AiChat UTCID07 - model gọi tool search_products có bộ lọc → tìm theo bộ lọc hợp lệ, gửi thẻ sản phẩm (SSE products), trả kết quả tool cho model ở lượt sau', async () => {
    const { h } = await setup();
    // Lead (Designer) → chế độ PRODUCT: model được cấp tool tìm sản phẩm.
    const conversation = await h.ai.createConversation(h.project.id, h.asLead, 'Chọn đồ');
    const sofa = h.addProduct({ name: 'Sofa da' });
    h.setProductHits('SOFA', [{ sourceId: sofa.id, score: 0.03 }]);
    h.model.toolCalls = [
      {
        callId: 'c1',
        name: 'search_products',
        argumentsJson: JSON.stringify({
          query: '  sofa da màu nâu ',
          categoryCode: 'SOFA',
          minPrice: 1000000,
          maxPrice: -5, // âm → bỏ bộ lọc
          colorFamily: 'BROWN',
          roomType: 'NOT_A_ROOM', // không thuộc enum → bỏ
          limit: 999, // vượt max → kẹp
        }),
      },
    ];
    h.model.reply = 'Có mẫu sofa da hợp với bạn.';

    const events = await drain(await h.ai.startReply(conversation.id, h.asLead, text('Tìm sofa da nâu'), signal()));

    const [query, , filter, limit] = h.chunks.searchProducts.mock.calls.at(-1)!;
    expect(query).toBe('sofa da màu nâu');
    expect(filter).toMatchObject({ categoryCode: 'SOFA', minPrice: '1000000.00', colorFamily: 'BROWN' });
    expect(filter).not.toHaveProperty('maxPrice', expect.anything());
    expect(filter.roomType).toBeUndefined();
    expect(limit).toBeGreaterThan(1);
    expect(events.map((e) => e.event)).toContain('products');
    const productsEvent = events.find((e) => e.event === 'products') as Extract<(typeof events)[number], { event: 'products' }>;
    expect(productsEvent.data.items.map((p) => p.id)).toEqual([sofa.id]);
    expect(events.some((e) => e.event === 'status' && e.data.kind === 'SEARCHING_PRODUCTS')).toBe(true);
    // Lượt 2: model nhận kết quả tool, không có tool-call nữa → trả lời.
    expect(h.model.turns).toHaveLength(2);
    expect(h.model.turns[0].tools.map((t) => t.name)).toEqual(['search_products', 'search_style_guides']);
    const toolResult = h.model.turns[1].input[0] as { type: string; callId: string; output: string };
    expect(toolResult).toMatchObject({ type: 'tool-result', callId: 'c1' });
    expect(JSON.parse(toolResult.output).products).toHaveLength(1);
    const done = events.at(-1) as Extract<(typeof events)[number], { event: 'done' }>;
    expect(done.data.message.content).toBe('Có mẫu sofa da hợp với bạn.');
  });

  it('UT_AiChat UTCID08 - tham số tool sai (không phải JSON, thiếu query, tool không tồn tại) → trả lỗi cho model để tự sửa, không ném lỗi; tool search_style_guides tra tư liệu phong cách', async () => {
    const { h } = await setup();
    const conversation = await h.ai.createConversation(h.project.id, h.asLead, null);
    h.model.toolCalls = [
      { callId: 'a', name: 'search_products', argumentsJson: '{không phải json' },
      { callId: 'b', name: 'search_products', argumentsJson: '{"query":"  "}' },
      { callId: 'c', name: 'delete_everything', argumentsJson: '{"query":"x"}' },
      { callId: 'd', name: 'search_style_guides', argumentsJson: '{"query":"Japandi","materialFamily":"WOOD"}' },
    ];

    const events = await drain(await h.ai.startReply(conversation.id, h.asLead, text('Japandi là gì?'), signal()));

    expect(events.at(-1)).toMatchObject({ event: 'done' });
    const outputs = (h.model.turns[1].input as { callId: string; output: string }[]).map((o) => [o.callId, JSON.parse(o.output)]);
    expect(outputs[0]).toEqual(['a', { error: 'Tham số không phải JSON hợp lệ' }]);
    expect(outputs[1]).toEqual(['b', { error: 'Thiếu "query"' }]);
    expect(outputs[2]).toEqual(['c', { error: 'Không có công cụ "delete_everything"' }]);
    expect(outputs[3][1].styleGuides).toEqual(['Japandi: gỗ sáng, tối giản']);
    expect(h.chunks.searchStyleGuides).toHaveBeenLastCalledWith(
      'Japandi',
      expect.anything(),
      expect.objectContaining({ materialFamily: 'WOOD' }),
      expect.any(Number),
    );
  });

  it('UT_AiChat UTCID09 - xem lịch sử tin theo trang (before = tin cũ nhất); id tin không thuộc hội thoại → NotFoundError AI_MESSAGE_NOT_FOUND', async () => {
    const { h, conversation } = await setup();
    await drain(await h.ai.startReply(conversation.id, h.asCustomer, text('Câu 1'), signal()));
    const [first] = h.messageStore;
    h.conversations.findMessagePage.mockResolvedValue({ items: [...h.messageStore].reverse(), hasMore: false });
    h.conversations.findMessageById.mockImplementation((id: string) => Promise.resolve(h.messageStore.find((m) => m.id === id) ?? null));

    const page = await h.ai.listMessages(conversation.id, h.asCustomer, undefined, 10);
    expect(page.items.length).toBeGreaterThan(0);
    await h.ai.listMessages(conversation.id, h.asCustomer, first.id, 10);
    expect(h.conversations.findMessagePage).toHaveBeenLastCalledWith(conversation.id, first, 10);

    const error = await caught(h.ai.listMessages(conversation.id, h.asCustomer, uuid(), 10));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('AI_MESSAGE_NOT_FOUND');
  });
});
