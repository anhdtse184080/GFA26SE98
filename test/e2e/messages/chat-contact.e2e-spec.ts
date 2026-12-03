import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import { as, assignLead, createProject, listOf, st, userId } from '../../helpers/e2e/flows.js';

/** FE-16: nhắn tin giữa Customer – Designer / Staff, gọi video, form liên hệ công khai. */
describe('Messages, video calls & contact API (FE-16)', () => {
  let ctx: E2eContext;
  let conversationId: string;

  beforeAll(async () => {
    ctx = await createE2eApp();
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const open = async (role: 'CUSTOMER' | 'DESIGNER' | 'SUPPLIER', participantEmail: string) =>
    ctx
      .http()
      .post('/conversations')
      .set(await as(ctx, role))
      .send({ participantId: await userId(ctx, participantEmail) });

  it('IT-FE16-01 - Customer thấy Lead trong danh bạ chat và mở hội thoại → 201; mở lại trả đúng hội thoại cũ', async () => {
    const contacts = await ctx.http().get('/chat-contacts').set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(JSON.stringify(contacts.body)).toContain(await userId(ctx, 'designer@e2e.test'));
    const first = await open('CUSTOMER', 'designer@e2e.test');
    expect([200, 201]).toContain(first.status);
    conversationId = first.body.id;
    const again = await open('CUSTOMER', 'designer@e2e.test');
    expect(again.body.id).toBe(conversationId);
  });

  it('IT-FE16-02 - Customer gửi tin → 201; Lead đọc được tin và đánh dấu đã đọc → 200', async () => {
    const sent = await ctx
      .http()
      .post(`/conversations/${conversationId}/messages`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ content: 'Chào anh, khi nào có bản concept?' })
      .expect(st(201));
    expect(sent.body.content).toBe('Chào anh, khi nào có bản concept?');
    const lead = await as(ctx, 'DESIGNER');
    const msgs = await ctx.http().get(`/conversations/${conversationId}/messages`).set(lead).expect(st(200));
    expect(listOf<{ id: string }>(msgs.body).map((m) => m.id)).toContain(sent.body.id);
    await ctx.http().put(`/conversations/${conversationId}/read-marker`).set(lead).send({}).expect(st(200));
    const conv = await ctx.http().get(`/conversations/${conversationId}`).set(lead).expect(st(200));
    expect(conv.body.unreadCount ?? 0).toBe(0);
  });

  it('IT-FE16-03 - Supplier mở hội thoại với Customer không có quan hệ → 403 CHAT_NOT_ALLOWED', async () => {
    const res = await open('SUPPLIER', 'customer@e2e.test');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CHAT_NOT_ALLOWED');
  });

  it('IT-FE16-04 - gửi tin không có nội dung và không có file → 400 MESSAGE_CONTENT_REQUIRED', async () => {
    const res = await ctx
      .http()
      .post(`/conversations/${conversationId}/messages`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({})
      .expect(st(400));
    expect(res.body.code).toBe('MESSAGE_CONTENT_REQUIRED');
  });

  it('IT-FE16-05 - Customer gọi video cho Lead → RINGING; Lead nhận → ONGOING; kết thúc → ENDED', async () => {
    const call = await ctx
      .http()
      .post(`/conversations/${conversationId}/video-calls`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({})
      .expect(st(201));
    const callId = call.body.id ?? call.body.call?.id;
    expect(JSON.stringify(call.body)).toContain('RINGING');
    const accepted = await ctx.http().post(`/video-calls/${callId}/acceptance`).set(await as(ctx, 'DESIGNER')).expect(st(200));
    expect(JSON.stringify(accepted.body)).toContain('ONGOING');
    const ended = await ctx.http().post(`/video-calls/${callId}/ending`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(ended.body.status).toBe('ENDED');
  });

  it('IT-FE16-06 - khách vãng lai gửi form liên hệ → 201, Staff thấy yêu cầu NEW và nhận xử lý; form có honeypot → không lưu', async () => {
    const body = {
      fullName: 'Nguyễn Văn Khách',
      email: 'lead-from-web@e2e.test',
      phone: '0901234567',
      topic: 'NEW_PROJECT',
      message: 'Tôi cần thiết kế căn hộ 2PN',
    };
    await ctx.http().post('/contact-inquiries').send(body).expect(st(201));
    await ctx
      .http()
      .post('/contact-inquiries')
      .send({ ...body, email: 'bot@e2e.test', website: 'http://spam.example' })
      .expect(st(201));
    const staff = await as(ctx, 'STAFF');
    const list = await ctx.http().get('/contact-inquiries').set(staff).expect(st(200));
    const items = listOf<{ id: string; email: string; status: string }>(list.body);
    const mine = items.find((i) => i.email === 'lead-from-web@e2e.test');
    expect(mine?.status).toBe('NEW');
    expect(items.some((i) => i.email === 'bot@e2e.test')).toBe(false);
    const upd = await ctx
      .http()
      .patch(`/contact-inquiries/${mine!.id}`)
      .set(staff)
      .send({ status: 'IN_PROGRESS', assignToMe: true, staffNote: 'Đã gọi lại' })
      .expect(st(200));
    expect(upd.body.status).toBe('IN_PROGRESS');
  });
});
