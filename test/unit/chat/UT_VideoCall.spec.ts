import { describe, expect, it } from 'vitest';
import { ConflictError } from '../../../src/common/errors/index.js';
import { CHAT_MESSAGE_CREATED_EVENT } from '../../../src/modules/chat/chat.service.js';
import { CHAT_VIDEO_CALL_CHANGED_EVENT } from '../../../src/modules/chat/video-calls.service.js';
import { caught } from '../../helpers/index.js';
import { createChatHarness } from './chat-harness.js';

async function setup() {
  const h = createChatHarness();
  const conv = await h.open(h.customer, h.staff);
  return { h, conv };
}

describe('UT_VideoCall', () => {
  it('UT_VideoCall UTCID01 - cặp được phép, callee online → cuộc gọi RINGING; tín hiệu (offer) chuyển tới callee', async () => {
    const { h, conv } = await setup();

    const session = await h.videoCalls.start(conv.id, h.asCustomer);

    expect(session.call).toMatchObject({
      conversationId: conv.id,
      callerId: h.customer.id,
      calleeId: h.staff.id,
      status: 'RINGING',
    });
    expect(session.iceServers.length).toBeGreaterThan(0);
    expect(h.eventsNamed(CHAT_VIDEO_CALL_CHANGED_EVENT)).toEqual([{ call: session.call }]);
    // Khi đang đổ chuông chưa chuyển tiếp tín hiệu; sau khi nhận, gateway chuyển offer của caller tới callee.
    expect(await h.videoCalls.getCallPeerId(session.call.id, h.customer.id)).toBeNull();
    await h.videoCalls.accept(session.call.id, h.asStaff);
    expect(await h.videoCalls.getCallPeerId(session.call.id, h.customer.id)).toBe(h.staff.id);
  });

  it('UT_VideoCall UTCID02 - callee nhận → cuộc gọi đang diễn ra (ONGOING)', async () => {
    const { h, conv } = await setup();
    const { call } = await h.videoCalls.start(conv.id, h.asCustomer);
    h.clock.advance(5_000);

    const session = await h.videoCalls.accept(call.id, h.asStaff);

    expect(session.call.status).toBe('ONGOING');
    expect(session.call.answeredAt).toEqual(h.clock.now());
    expect(h.eventsNamed(CHAT_VIDEO_CALL_CHANGED_EVENT)).toHaveLength(2);
  });

  it('UT_VideoCall UTCID03 - một bên kết thúc → ENDED kèm thời lượng; ghi tin SYSTEM', async () => {
    const { h, conv } = await setup();
    const { call } = await h.videoCalls.start(conv.id, h.asCustomer);
    await h.videoCalls.accept(call.id, h.asStaff);
    h.clock.advance(125_000); // 2 phút 5 giây

    const ended = await h.videoCalls.end(call.id, h.asStaff);

    expect(ended.status).toBe('ENDED');
    expect(ended.endedAt).toEqual(h.clock.now());
    expect(ended.durationSeconds()).toBe(125);
    const system = [...h.messageStore.values()].find((m) => m.videoCallId === call.id)!;
    expect(system).toMatchObject({ messageType: 'SYSTEM', content: 'Cuộc gọi video · 02:05' });
    expect(h.eventsNamed(CHAT_MESSAGE_CREATED_EVENT).map((e) => e.message)).toContain(system);
  });

  it('UT_VideoCall UTCID04 - caller đang trong cuộc gọi khác → ConflictError USER_BUSY', async () => {
    const { h, conv } = await setup();
    await h.videoCalls.start(conv.id, h.asCustomer);
    const other = await h.open(h.customer, h.designer);

    const error = await caught(h.videoCalls.start(other.id, h.asCustomer));

    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('USER_BUSY');
    expect(h.callStore.size).toBe(1);
  });
});
