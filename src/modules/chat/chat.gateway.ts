import { Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { DomainError } from '../../common/errors/index.js';
import { AuthService } from '../auth/auth.service.js';
import {
  CHAT_CONVERSATION_READ_EVENT,
  CHAT_MESSAGE_CREATED_EVENT,
  type ChatConversationReadEvent,
  type ChatMessageCreatedEvent,
  ChatService,
} from './chat.service.js';
import {
  ChatMessageResponseDto,
  VideoCallResponseDto,
} from './dto/chat.response.dto.js';
import type { VideoCallStatus } from './entities/video-call.entity.js';
import {
  CHAT_VIDEO_CALL_CHANGED_EVENT,
  type ChatVideoCallChangedEvent,
  VideoCallsService,
} from './video-calls.service.js';

/** setTimeout tối đa (~24,8 ngày). */
const MAX_TIMER_MS = 2_147_483_647;
/**
 * User mất hết socket: chờ chừng này rồi mới coi là offline (kết thúc cuộc gọi). Đủ để client kết nối lại bằng token
 * mới khi token cũ hết hạn (server ngắt socket đúng lúc hết hạn) hoặc khi mạng chập chờn / tải lại trang.
 */
export const CHAT_OFFLINE_GRACE_MS = 10_000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNAL_KINDS = ['offer', 'answer', 'ice-candidate'] as const;
type SignalKind = (typeof SIGNAL_KINDS)[number];

/** Sự kiện server đẩy theo trạng thái cuộc gọi. */
const CALL_EVENT_BY_STATUS: Readonly<Record<VideoCallStatus, string>> = {
  RINGING: 'call.incoming',
  ONGOING: 'call.accepted',
  DECLINED: 'call.declined',
  ENDED: 'call.ended',
  MISSED: 'call.ended',
  CANCELLED: 'call.ended',
};

interface ChatSocketData {
  user?: AuthUser;
  expiryTimer?: NodeJS.Timeout;
}
type ChatSocket = Socket<
  Record<string, never>,
  Record<string, never>,
  Record<string, never>,
  ChatSocketData
>;

interface SignalAck {
  ok: boolean;
  code?: string;
}

const roomOf = (userId: string) => `user:${userId}`;

/**
 * socket.io namespace `/chat` (ARCHITECTURE §7 Chat realtime). Kết nối kèm `auth: { token }` (access token); sai → client
 * nhận `connect_error` (`err.data.code`). Server không nhận tin qua socket (gửi tin qua REST), chỉ:
 * - đẩy `message.created`, `conversation.read`, `call.*` sau commit (nghe event của service);
 * - chuyển tiếp `call.signal` (offer / answer / ICE) giữa hai bên của cuộc gọi ONGOING;
 * - user mất hết socket quá `CHAT_OFFLINE_GRACE_MS` → kết thúc cuộc gọi của user (token hết hạn thì server ngắt socket:
 *   client kết nối lại bằng token mới trong thời gian chờ để giữ cuộc gọi).
 */
@WebSocketGateway({ namespace: '/chat' })
export class ChatGateway implements OnGatewayInit, OnGatewayDisconnect {
  private readonly logger = new Logger(ChatGateway.name);

  @WebSocketServer()
  private readonly server: Namespace;

  /** Hẹn giờ coi user là offline (theo user id), hủy khi user kết nối lại trong thời gian chờ. */
  private readonly offlineTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly auth: AuthService,
    private readonly chat: ChatService,
    private readonly videoCalls: VideoCallsService,
  ) {}

  afterInit(server: Namespace): void {
    server.use((socket, next) => {
      this.authenticate(socket as ChatSocket).then(
        () => next(),
        (error: unknown) => next(this.connectError(error)),
      );
    });
  }

  async handleDisconnect(client: ChatSocket): Promise<void> {
    clearTimeout(client.data.expiryTimer);
    const user = client.data.user;
    if (!user) return;
    try {
      // Socket đã rời mọi room trước sự kiện disconnect.
      if (await this.hasSockets(user.id)) return;
      this.scheduleOffline(user.id);
    } catch (error) {
      this.logError(`Không xử lý được ngắt kết nối của ${user.id}`, error);
    }
  }

  /** Chuyển tiếp tín hiệu WebRTC sang bên kia của cuộc gọi ONGOING; ack `{ ok, code? }`. */
  @SubscribeMessage('call.signal')
  async relaySignal(
    @ConnectedSocket() client: ChatSocket,
    @MessageBody() body: unknown,
  ): Promise<SignalAck> {
    const user = client.data.user;
    if (!user) return { ok: false, code: 'UNAUTHENTICATED' };
    const signal = this.parseSignal(body);
    if (!signal) return { ok: false, code: 'INVALID_SIGNAL' };
    const peerId = await this.videoCalls.getCallPeerId(signal.callId, user.id);
    if (!peerId) return { ok: false, code: 'VIDEO_CALL_NOT_ONGOING' };
    this.server.to(roomOf(peerId)).emit('call.signal', {
      ...signal,
      fromUserId: user.id,
    });
    return { ok: true };
  }

  @OnEvent(CHAT_MESSAGE_CREATED_EVENT)
  onMessageCreated(event: ChatMessageCreatedEvent): void {
    this.server.to(event.participantIds.map(roomOf)).emit('message.created', {
      conversationId: event.message.conversationId,
      message: ChatMessageResponseDto.from(event.message),
    });
  }

  @OnEvent(CHAT_CONVERSATION_READ_EVENT)
  onConversationRead(event: ChatConversationReadEvent): void {
    this.server.to(event.participantIds.map(roomOf)).emit('conversation.read', {
      conversationId: event.conversationId,
      userId: event.userId,
      lastReadAt: event.lastReadAt,
    });
  }

  @OnEvent(CHAT_VIDEO_CALL_CHANGED_EVENT)
  onVideoCallChanged(event: ChatVideoCallChangedEvent): void {
    const { call } = event;
    this.server
      .to([roomOf(call.callerId), roomOf(call.calleeId)])
      .emit(CALL_EVENT_BY_STATUS[call.status], {
        call: VideoCallResponseDto.from(call),
      });
  }

  /** Xác thực token, kiểm role chat, vào room `user:<id>`, hẹn ngắt khi token hết hạn. */
  private async authenticate(socket: ChatSocket): Promise<void> {
    const auth = socket.handshake.auth as Record<string, unknown> | undefined;
    const header = socket.handshake.headers.authorization;
    const token =
      typeof auth?.token === 'string'
        ? auth.token.replace(/^Bearer\s+/i, '')
        : header?.replace(/^Bearer\s+/i, '');
    if (!token) {
      throw Object.assign(new Error('Vui lòng đăng nhập'), {
        code: 'UNAUTHENTICATED',
      });
    }
    const { user, expiresAt } = await this.auth.authenticateAccessToken(token);
    this.chat.assertChatRole(user);
    socket.data.user = user;
    await socket.join(roomOf(user.id));
    this.cancelOffline(user.id);
    const ttl = Math.min(
      Math.max(expiresAt.getTime() - Date.now(), 0),
      MAX_TIMER_MS,
    );
    socket.data.expiryTimer = setTimeout(() => socket.disconnect(true), ttl);
  }

  private async hasSockets(userId: string): Promise<boolean> {
    return (await this.server.in(roomOf(userId)).fetchSockets()).length > 0;
  }

  /** Hết thời gian chờ mà user vẫn không có socket nào → kết thúc cuộc gọi của user. */
  private scheduleOffline(userId: string): void {
    this.cancelOffline(userId);
    const timer = setTimeout(() => {
      this.offlineTimers.delete(userId);
      void (async () => {
        try {
          if (await this.hasSockets(userId)) return;
          await this.videoCalls.handleUserOffline(userId);
        } catch (error) {
          this.logError(`Không kết thúc được cuộc gọi của ${userId}`, error);
        }
      })();
    }, CHAT_OFFLINE_GRACE_MS);
    this.offlineTimers.set(userId, timer);
  }

  private cancelOffline(userId: string): void {
    const timer = this.offlineTimers.get(userId);
    if (!timer) return;
    clearTimeout(timer);
    this.offlineTimers.delete(userId);
  }

  private logError(message: string, error: unknown): void {
    this.logger.error(
      message,
      error instanceof Error ? error.stack : String(error),
    );
  }

  /** Lỗi middleware → `connect_error` ở client, `err.data = { code }`. */
  private connectError(error: unknown): Error {
    const code =
      error instanceof DomainError
        ? error.code
        : (((error as { code?: unknown }).code as string | undefined) ??
          'UNAUTHENTICATED');
    const message =
      error instanceof Error ? error.message : 'Không kết nối được chat';
    return Object.assign(new Error(message), { data: { code } });
  }

  private parseSignal(
    body: unknown,
  ): { callId: string; kind: SignalKind; data: unknown } | null {
    if (typeof body !== 'object' || body === null) return null;
    const { callId, kind, data } = body as Record<string, unknown>;
    if (typeof callId !== 'string' || !UUID_PATTERN.test(callId)) return null;
    if (!SIGNAL_KINDS.includes(kind as SignalKind)) return null;
    if (data === undefined) return null;
    return { callId, kind: kind as SignalKind, data };
  }
}
