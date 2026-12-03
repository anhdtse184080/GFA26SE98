import { EventEmitter2 } from '@nestjs/event-emitter';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import { ConversationsRepository } from '../../../src/modules/chat/conversations.repository.js';
import { Conversation } from '../../../src/modules/chat/entities/conversation.entity.js';
import { Message } from '../../../src/modules/chat/entities/message.entity.js';
import { VideoCall } from '../../../src/modules/chat/entities/video-call.entity.js';
import { MessagesRepository } from '../../../src/modules/chat/messages.repository.js';
import { VideoCallsRepository } from '../../../src/modules/chat/video-calls.repository.js';
import { VideoCallsService } from '../../../src/modules/chat/video-calls.service.js';
import { DesignsService } from '../../../src/modules/designs/designs.service.js';
import type { ProjectChatLink } from '../../../src/modules/projects/projects.service.js';
import { ProjectsService } from '../../../src/modules/projects/projects.service.js';
import type { User } from '../../../src/modules/users/entities/user.entity.js';
import { UsersService } from '../../../src/modules/users/users.service.js';
import {
  authOf,
  build,
  FakeClock,
  fakeConfig,
  fakeUnitOfWork,
  InMemoryFileStorage,
  makeUser,
  mockOf,
  uuid,
} from '../../helpers/index.js';

/**
 * ChatService + VideoCallsService thật. Repository hội thoại / tin / cuộc gọi là bản trong bộ nhớ (mock) mô phỏng
 * đúng câu SQL (vd `countUnread`: tin của bên kia sau mốc đã đọc). ProjectsService (quyền theo dự án chung),
 * UsersService, DesignsService là mock; FileStorage trong bộ nhớ.
 * Dự án chung: customer – staff – designer lead; supplier không chung dự án với ai.
 */
export function createChatHarness() {
  const clock = new FakeClock();
  const customer = makeUser('CUSTOMER');
  const staff = makeUser('STAFF');
  const designer = makeUser('DESIGNER');
  const supplier = makeUser('SUPPLIER');
  const usersById = new Map<string, User>([customer, staff, designer, supplier].map((u) => [u.id, u]));
  const users = mockOf(UsersService);
  users.findWithProfiles.mockImplementation((id: string) => Promise.resolve(usersById.get(id) ?? null));
  users.findManyWithProfiles.mockImplementation((ids: readonly string[]) =>
    Promise.resolve(ids.map((id) => usersById.get(id)).filter((u): u is User => !!u)),
  );

  const link: ProjectChatLink = {
    projectId: uuid(),
    code: 'PRJ-20261201-AB12',
    title: 'Căn hộ A',
    customerId: customer.id,
    staffId: staff.id,
    leadId: designer.id,
    memberIds: [],
  };
  const projects = mockOf(ProjectsService);
  projects.findChatLinks.mockImplementation((userId: string) =>
    Promise.resolve(
      [link].filter((l) => [l.customerId, l.staffId, l.leadId, ...l.memberIds].includes(userId)),
    ),
  );

  // ---- hội thoại ----
  const conversationStore = new Map<string, Conversation>();
  const conversations = mockOf(ConversationsRepository);
  conversations.findById.mockImplementation((id: string) => Promise.resolve(conversationStore.get(id) ?? null));
  conversations.findOrCreate.mockImplementation((a: string, b: string) => {
    const found = [...conversationStore.values()].find((c) => c.userAId === a && c.userBId === b);
    if (found) return Promise.resolve({ conversation: found, created: false });
    const c = build(Conversation, {
      id: uuid(),
      userAId: a,
      userBId: b,
      userALastReadAt: null,
      userBLastReadAt: null,
      lastMessageAt: null,
      createdAt: clock.now(),
    });
    conversationStore.set(c.id, c);
    return Promise.resolve({ conversation: c, created: true });
  });
  conversations.updateLastMessageAt.mockImplementation((id: string, at: Date) => {
    const c = conversationStore.get(id)!;
    if (!c.lastMessageAt || c.lastMessageAt < at) c.lastMessageAt = at;
    return Promise.resolve();
  });
  conversations.updateReadMarker.mockImplementation((conv: Conversation, userId: string, at: Date) => {
    const c = conversationStore.get(conv.id)!;
    const key = c.userAId === userId ? 'userALastReadAt' : 'userBLastReadAt';
    if (!c[key] || c[key]! < at) c[key] = at;
    return Promise.resolve();
  });

  // ---- tin nhắn (không có update / delete) ----
  const messageStore = new Map<string, Message>();
  const messages = mockOf(MessagesRepository);
  messages.create.mockImplementation((input: Partial<Message>) => {
    const m = build(Message, { id: input.id ?? uuid(), ...input, createdAt: clock.now() });
    messageStore.set(m.id, m);
    return Promise.resolve(m);
  });
  messages.findById.mockImplementation((id: string) => Promise.resolve(messageStore.get(id) ?? null));
  messages.findLatestByConversations.mockImplementation((ids: readonly string[]) => {
    const out = new Map<string, Message>();
    for (const m of messageStore.values()) {
      if (!ids.includes(m.conversationId)) continue;
      const cur = out.get(m.conversationId);
      if (!cur || cur.createdAt <= m.createdAt) out.set(m.conversationId, m);
    }
    return Promise.resolve(out);
  });
  messages.countUnread.mockImplementation((userId: string, ids: readonly string[]) => {
    const out = new Map<string, number>();
    for (const m of messageStore.values()) {
      if (!ids.includes(m.conversationId) || m.senderId === userId) continue;
      const read = conversationStore.get(m.conversationId)!.lastReadAtOf(userId);
      if (read && m.createdAt <= read) continue;
      out.set(m.conversationId, (out.get(m.conversationId) ?? 0) + 1);
    }
    return Promise.resolve(out);
  });

  // ---- cuộc gọi ----
  const callStore = new Map<string, VideoCall>();
  const calls = mockOf(VideoCallsRepository);
  calls.create.mockImplementation((input: Partial<VideoCall>) => {
    const call = build(VideoCall, {
      id: uuid(),
      answeredAt: null,
      endedAt: null,
      ...input,
      createdAt: clock.now(),
    });
    callStore.set(call.id, call);
    return Promise.resolve(call);
  });
  calls.findById.mockImplementation((id: string) => Promise.resolve(callStore.get(id) ?? null));
  calls.findByIdForUpdate.mockImplementation((id: string) => Promise.resolve(callStore.get(id) ?? null));
  calls.lockUsers.mockResolvedValue(undefined);
  calls.existsActiveForUsers.mockImplementation((ids: readonly string[]) =>
    Promise.resolve(
      [...callStore.values()].some(
        (c) => c.isActive() && (ids.includes(c.callerId) || ids.includes(c.calleeId)),
      ),
    ),
  );
  calls.save.mockImplementation((c: VideoCall) => {
    callStore.set(c.id, c);
    return Promise.resolve(c);
  });

  const events = new EventEmitter2();
  const emitted: { name: string; payload: any }[] = [];
  events.onAny((name, payload) => emitted.push({ name: String(name), payload }));

  const storage = new InMemoryFileStorage();
  const uow = fakeUnitOfWork();
  const designs = mockOf(DesignsService);
  const chat = new ChatService(conversations, messages, projects, users, designs, uow, events, storage, clock);
  const videoCalls = new VideoCallsService(calls, chat, uow, events, clock, fakeConfig());

  /** Mở hội thoại giữa hai người (qua service thật). */
  const open = async (a: User, b: User) => (await chat.openConversation(authOf(a), b.id)).view.conversation;
  const eventsNamed = (name: string) => emitted.filter((e) => e.name === name).map((e) => e.payload);

  return {
    clock,
    customer,
    staff,
    designer,
    supplier,
    usersById,
    link,
    conversationStore,
    messageStore,
    callStore,
    conversations,
    messages,
    calls,
    storage,
    events,
    chat,
    videoCalls,
    open,
    eventsNamed,
    asCustomer: authOf(customer),
    asStaff: authOf(staff),
    asDesigner: authOf(designer),
    asSupplier: authOf(supplier),
  };
}
