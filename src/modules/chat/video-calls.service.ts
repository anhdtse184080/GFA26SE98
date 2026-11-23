import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/index.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  type EnvironmentVariables,
  type IceServerConfig,
  parseIceServers,
} from '../../config/env.validation.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ChatService } from './chat.service.js';
import {
  VIDEO_CALL_RING_TIMEOUT_MS,
  type VideoCall,
  type VideoCallEndReason,
} from './entities/video-call.entity.js';
import { VideoCallsRepository } from './video-calls.repository.js';

export const CHAT_VIDEO_CALL_CHANGED_EVENT = 'chat.video-call-changed';

/** Payload event (phát sau commit; `ChatGateway` đẩy `call.*` tới room của hai bên). */
export interface ChatVideoCallChangedEvent {
  call: VideoCall;
}

export interface VideoCallSession {
  call: VideoCall;
  iceServers: IceServerConfig[];
}

/**
 * Gọi video 1-1 (DB_CONTEXT §4.8, §6 quy tắc 16): WebRTC P2P, server chỉ giữ trạng thái cuộc gọi và chuyển tiếp tín
 * hiệu (`ChatGateway`). Quyền gọi = quyền nhắn tin (`ChatService.getSendableConversation`). Cuộc gọi kết thúc ghi một
 * tin SYSTEM vào hội thoại. Tách khỏi `ChatService` vì vượt ~600 dòng (ARCHITECTURE §3).
 */
@Injectable()
export class VideoCallsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(VideoCallsService.name);
  private readonly iceServers: IceServerConfig[];

  constructor(
    private readonly calls: VideoCallsRepository,
    private readonly chat: ChatService,
    private readonly uow: UnitOfWork,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    // Env đã được validate khi khởi động (IsIceServersJson) nên không null.
    this.iceServers =
      parseIceServers(config.get('WEBRTC_ICE_SERVERS', { infer: true })) ?? [];
  }

  /** Cuộc gọi còn RINGING / ONGOING từ lần chạy trước (mọi socket đã mất) → MISSED / ENDED. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const ids = await this.calls.findAllActiveIds();
      for (const id of ids) await this.finishCall(id, null, 'TIMEOUT');
      if (ids.length) {
        this.logger.log(`Đóng ${ids.length} cuộc gọi còn sót khi khởi động`);
      }
    } catch (error) {
      this.logger.error(
        'Không dọn được cuộc gọi còn sót',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /**
   * Gọi người còn lại của hội thoại: cuộc gọi RINGING, callee nhận `call.incoming`.
   * @throws NotFoundError `CONVERSATION_NOT_FOUND`
   * @throws ForbiddenError `CHAT_NOT_ALLOWED`
   * @throws BusinessRuleError `CHAT_RECIPIENT_INACTIVE`
   * @throws ConflictError `USER_BUSY`
   */
  async start(
    conversationId: string,
    actor: AuthUser,
  ): Promise<VideoCallSession> {
    const { conversation, other } = await this.chat.getSendableConversation(
      conversationId,
      actor,
    );
    const call = await this.uow.run(async () => {
      // Khóa cả hai người: A gọi B và B gọi A (hoặc C, D cùng gọi B) cùng lúc thì chỉ một cuộc được tạo.
      await this.calls.lockUsers([actor.id, other.id]);
      if (await this.calls.existsActiveForUsers([actor.id, other.id])) {
        throw new ConflictError(
          'USER_BUSY',
          'Bạn hoặc người nhận đang trong một cuộc gọi khác',
        );
      }
      return this.calls.create({
        conversationId: conversation.id,
        callerId: actor.id,
        calleeId: other.id,
        status: 'RINGING',
      });
    });
    this.emitCall(call);
    return { call, iceServers: this.iceServers };
  }

  /**
   * Callee nhận: RINGING → ONGOING; caller nhận `call.accepted` rồi gửi offer qua `call.signal`.
   * @throws NotFoundError `VIDEO_CALL_NOT_FOUND`
   * @throws ForbiddenError `NOT_VIDEO_CALL_CALLEE`
   * @throws BusinessRuleError `INVALID_VIDEO_CALL_STATUS_TRANSITION`
   */
  async accept(id: string, actor: AuthUser): Promise<VideoCallSession> {
    const call = await this.uow.run(async () => {
      const locked = await this.getCallOrThrow(id, actor, true);
      this.assertCallee(locked, actor);
      locked.accept(this.clock.now());
      return this.calls.save(locked);
    });
    this.emitCall(call);
    return { call, iceServers: this.iceServers };
  }

  /**
   * Callee từ chối: RINGING → DECLINED, ghi tin SYSTEM.
   * @throws NotFoundError `VIDEO_CALL_NOT_FOUND`
   * @throws ForbiddenError `NOT_VIDEO_CALL_CALLEE`
   * @throws BusinessRuleError `INVALID_VIDEO_CALL_STATUS_TRANSITION`
   */
  async decline(id: string, actor: AuthUser): Promise<VideoCall> {
    const call = await this.getCallOrThrow(id, actor);
    this.assertCallee(call, actor);
    if (call.status !== 'RINGING') {
      throw new BusinessRuleError(
        'INVALID_VIDEO_CALL_STATUS_TRANSITION',
        'Chỉ từ chối được cuộc gọi đang đổ chuông',
        { from: call.status, to: 'DECLINED' },
      );
    }
    return this.finishCallOrThrow(id, actor.id);
  }

  /**
   * Một bên kết thúc: ONGOING → ENDED; caller khi RINGING → CANCELLED (callee bấm khi RINGING = từ chối). Ghi tin SYSTEM.
   * @throws NotFoundError `VIDEO_CALL_NOT_FOUND`
   * @throws BusinessRuleError `INVALID_VIDEO_CALL_STATUS_TRANSITION`
   */
  async end(id: string, actor: AuthUser): Promise<VideoCall> {
    await this.getCallOrThrow(id, actor);
    return this.finishCallOrThrow(id, actor.id);
  }

  /** Người còn lại của cuộc gọi ONGOING mà `userId` tham gia (để chuyển tiếp tín hiệu WebRTC); không hợp lệ → `null`. */
  async getCallPeerId(callId: string, userId: string): Promise<string | null> {
    const call = await this.calls.findById(callId);
    if (!call || call.status !== 'ONGOING' || !call.hasParticipant(userId)) {
      return null;
    }
    return call.peerOf(userId);
  }

  /** User mất hết kết nối socket: kết thúc các cuộc gọi của user (callee đang đổ chuông → MISSED). */
  async handleUserOffline(userId: string): Promise<void> {
    const ids = await this.calls.findActiveIdsOfUser(userId);
    for (const id of ids) await this.finishCall(id, userId, 'DISCONNECT');
  }

  /** Job: cuộc gọi đổ chuông quá 45 giây → MISSED. Trả số cuộc đã đóng. */
  async expireRingingCalls(now: Date): Promise<number> {
    const ids = await this.calls.findRingingIdsCreatedBefore(
      new Date(now.getTime() - VIDEO_CALL_RING_TIMEOUT_MS),
    );
    let expired = 0;
    for (const id of ids) {
      if (await this.finishCall(id, null, 'TIMEOUT')) expired += 1;
    }
    return expired;
  }

  // ---------- Private ----------

  /** Cuộc gọi mà actor tham gia (`forUpdate`: khóa dòng, gọi trong transaction); người khác → 404. */
  private async getCallOrThrow(
    id: string,
    actor: AuthUser,
    forUpdate = false,
  ): Promise<VideoCall> {
    this.chat.assertChatRole(actor);
    const call = forUpdate
      ? await this.calls.findByIdForUpdate(id)
      : await this.calls.findById(id);
    if (!call?.hasParticipant(actor.id)) throw this.callNotFound(id);
    return call;
  }

  private callNotFound(id: string): NotFoundError {
    return new NotFoundError(
      'VIDEO_CALL_NOT_FOUND',
      'Không tìm thấy cuộc gọi',
      {
        videoCallId: id,
      },
    );
  }

  /** @throws ForbiddenError `NOT_VIDEO_CALL_CALLEE` */
  private assertCallee(call: VideoCall, actor: AuthUser): void {
    if (call.calleeId !== actor.id) {
      throw new ForbiddenError(
        'NOT_VIDEO_CALL_CALLEE',
        'Chỉ người được gọi mới nhận / từ chối được cuộc gọi',
        { videoCallId: call.id },
      );
    }
  }

  /** Người dùng bấm kết thúc / từ chối: cuộc gọi đã kết thúc → lỗi chuyển trạng thái. */
  private async finishCallOrThrow(
    id: string,
    byUserId: string,
  ): Promise<VideoCall> {
    const call = await this.finishCall(id, byUserId, 'HANG_UP', true);
    if (!call) throw this.callNotFound(id);
    return call;
  }

  /**
   * Kết thúc cuộc gọi (khóa dòng): đổi trạng thái, ghi tin SYSTEM; commit xong đẩy `call.*` + `message.created`.
   * Cuộc gọi đã kết thúc: `strict` → lỗi chuyển trạng thái (từ entity), không thì bỏ qua (`null`).
   */
  private async finishCall(
    id: string,
    byUserId: string | null,
    reason: VideoCallEndReason,
    strict = false,
  ): Promise<VideoCall | null> {
    const result = await this.uow.run(async () => {
      const call = await this.calls.findByIdForUpdate(id);
      if (!call || (!call.isActive() && !strict)) return null;
      call.finish(byUserId, this.clock.now(), reason);
      const saved = await this.calls.save(call);
      const message = await this.chat.appendSystemMessage({
        conversationId: saved.conversationId,
        senderId: saved.callerId,
        content: this.summary(saved),
        videoCallId: saved.id,
      });
      return { call: saved, message };
    });
    if (!result) return null;
    this.emitCall(result.call);
    this.chat.publishMessage(
      [result.call.callerId, result.call.calleeId],
      result.message,
    );
    return result.call;
  }

  private summary(call: VideoCall): string {
    switch (call.status) {
      case 'ENDED': {
        const total = call.durationSeconds();
        const mm = String(Math.floor(total / 60)).padStart(2, '0');
        const ss = String(total % 60).padStart(2, '0');
        return `Cuộc gọi video · ${mm}:${ss}`;
      }
      case 'DECLINED':
        return 'Cuộc gọi video bị từ chối';
      case 'CANCELLED':
        return 'Cuộc gọi video đã hủy';
      default:
        return 'Cuộc gọi video nhỡ';
    }
  }

  private emitCall(call: VideoCall): void {
    this.events.emit(CHAT_VIDEO_CALL_CHANGED_EVENT, {
      call,
    } satisfies ChatVideoCallChangedEvent);
  }
}
