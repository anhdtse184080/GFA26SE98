import { describe, expect, it } from 'vitest';
import { BusinessRuleError, ForbiddenError } from '../../../src/common/errors/index.js';
import {
  CHAT_CONVERSATION_READ_EVENT,
  CHAT_MESSAGE_CREATED_EVENT,
  ChatService,
} from '../../../src/modules/chat/chat.service.js';
import { MessagesRepository } from '../../../src/modules/chat/messages.repository.js';
import { caught, pdfBytes, uploaded } from '../../helpers/index.js';
import { createChatHarness } from './chat-harness.js';

describe('UT_ChatMessages', () => {
  it('UT_ChatMessages UTCID01 - customer và staff (cặp được phép) → lưu tin; đẩy qua gateway (event message.created)', async () => {
    const h = createChatHarness();
    const conv = await h.open(h.customer, h.staff);

    const message = await h.chat.sendMessage(conv.id, h.asCustomer, { content: '  Chào anh, khi nào khảo sát? ' });

    expect(message).toMatchObject({
      conversationId: conv.id,
      senderId: h.customer.id,
      messageType: 'TEXT',
      content: 'Chào anh, khi nào khảo sát?',
    });
    expect(h.messageStore.get(message.id)).toBe(message);
    expect(conv.lastMessageAt).toEqual(h.clock.now());
    const pushed = h.eventsNamed(CHAT_MESSAGE_CREATED_EVENT);
    expect(pushed).toHaveLength(1);
    expect(pushed[0].message).toBe(message);
    expect(new Set(pushed[0].participantIds)).toEqual(new Set([h.customer.id, h.staff.id]));
  });

  it('UT_ChatMessages UTCID02 - cặp không được phép (customer – supplier) → ForbiddenError CHAT_NOT_ALLOWED', async () => {
    const h = createChatHarness();

    const open = await caught(h.chat.openConversation(h.asCustomer, h.supplier.id));
    expect(open).toBeInstanceOf(ForbiddenError);
    expect(open.code).toBe('CHAT_NOT_ALLOWED');
    expect(h.conversationStore.size).toBe(0);

    // Hội thoại có sẵn (dữ liệu cũ) cũng không gửi được.
    const { conversation } = await h.conversations.findOrCreate(
      ...([h.customer.id, h.supplier.id].sort() as [string, string]),
    );
    const send = await caught(h.chat.sendMessage(conversation.id, h.asCustomer, { content: 'Xin chào' }));
    expect(send).toBeInstanceOf(ForbiddenError);
    expect(send.code).toBe('CHAT_NOT_ALLOWED');
    expect(h.messageStore.size).toBe(0);
    expect(h.eventsNamed(CHAT_MESSAGE_CREATED_EVENT)).toHaveLength(0);
  });

  it('UT_ChatMessages UTCID03 - file đính kèm sai loại → BusinessRuleError INVALID_CHAT_ATTACHMENT', async () => {
    const h = createChatHarness();
    const conv = await h.open(h.customer, h.staff);

    const exe = uploaded(Buffer.from('MZ\x90\x00fake-exe'), 'setup.exe', 'application/octet-stream');
    const error = await caught(h.chat.sendMessage(conv.id, h.asCustomer, {}, exe));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_CHAT_ATTACHMENT');

    // Đuôi .pdf nhưng nội dung không phải PDF (không tin mimetype client) → cũng bị chặn.
    const fake = await caught(
      h.chat.sendMessage(conv.id, h.asCustomer, {}, uploaded(Buffer.from('not a pdf'), 'a.pdf', 'application/pdf')),
    );
    expect(fake.code).toBe('INVALID_CHAT_ATTACHMENT');
    expect(h.messageStore.size).toBe(0);
    expect(h.storage.keys().length).toBe(0);

    // Đối chứng: PDF thật được nhận.
    const ok = await h.chat.sendMessage(conv.id, h.asCustomer, {}, uploaded(pdfBytes(), 'hop-dong.pdf'));
    expect(ok).toMatchObject({ messageType: 'FILE', attachmentMimeType: 'application/pdf', attachmentName: 'hop-dong.pdf' });
  });

  it('UT_ChatMessages UTCID04 - đọc hội thoại → số tin chưa đọc về 0; không có API xóa tin', async () => {
    const h = createChatHarness();
    const conv = await h.open(h.customer, h.staff);
    await h.chat.sendMessage(conv.id, h.asStaff, { content: 'Tin 1' });
    h.clock.advance(1000);
    await h.chat.sendMessage(conv.id, h.asStaff, { content: 'Tin 2' });
    h.clock.advance(1000);

    expect((await h.chat.getConversation(conv.id, h.asCustomer)).unreadCount).toBe(2);
    expect((await h.chat.getConversation(conv.id, h.asStaff)).unreadCount).toBe(0); // tin của mình

    const read = await h.chat.markRead(conv.id, h.asCustomer);

    expect(read.lastReadAt).toEqual(h.clock.now());
    expect((await h.chat.getConversation(conv.id, h.asCustomer)).unreadCount).toBe(0);
    expect(h.eventsNamed(CHAT_CONVERSATION_READ_EVENT)).toHaveLength(1);
    // Không xóa tin: service và repository không có hàm xóa / sửa.
    const serviceMethods = Object.getOwnPropertyNames(ChatService.prototype);
    const repoMethods = Object.getOwnPropertyNames(MessagesRepository.prototype);
    for (const name of [...serviceMethods, ...repoMethods]) {
      expect(name).not.toMatch(/delete|remove|update|edit/i);
    }
  });
});
