import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { BusinessRuleError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { User } from '../../users/entities/user.entity.js';
import { Conversation } from './conversation.entity.js';

export const VIDEO_CALL_STATUSES = [
  'RINGING',
  'ONGOING',
  'ENDED',
  'DECLINED',
  'MISSED',
  'CANCELLED',
] as const;
export type VideoCallStatus = (typeof VIDEO_CALL_STATUSES)[number];

/** Cuộc gọi đang chiếm máy của hai bên (người đang ở cuộc này gọi / nhận cuộc khác → `USER_BUSY`). */
export const ACTIVE_VIDEO_CALL_STATUSES: readonly VideoCallStatus[] = [
  'RINGING',
  'ONGOING',
];

/**
 * DB_CONTEXT §4.8, §6 quy tắc 16: RINGING → ONGOING (callee nhận) | DECLINED (callee từ chối) | MISSED (hết giờ đổ
 * chuông / callee mất kết nối) | CANCELLED (caller hủy / mất kết nối); ONGOING → ENDED. Các trạng thái còn lại là cuối.
 */
const VIDEO_CALL_STATUS_TRANSITIONS: Readonly<
  Record<VideoCallStatus, readonly VideoCallStatus[]>
> = {
  RINGING: ['ONGOING', 'DECLINED', 'MISSED', 'CANCELLED'],
  ONGOING: ['ENDED'],
  ENDED: [],
  DECLINED: [],
  MISSED: [],
  CANCELLED: [],
};

/** `HANG_UP`: bấm kết thúc / từ chối; `TIMEOUT`: hết giờ đổ chuông, app khởi động lại; `DISCONNECT`: mất hết socket. */
export type VideoCallEndReason = 'HANG_UP' | 'TIMEOUT' | 'DISCONNECT';

/** Thời gian đổ chuông tối đa trước khi thành MISSED. */
export const VIDEO_CALL_RING_TIMEOUT_MS = 45_000;

/** Cuộc gọi video 1-1 (WebRTC P2P; server chỉ chuyển tín hiệu, không lưu media). Log: không xóa. */
@Entity({ name: 'video_calls' })
@Index('idx_video_calls_conversation_id', ['conversationId'])
@Index('idx_video_calls_caller_id_status', ['callerId', 'status'])
@Index('idx_video_calls_callee_id_status', ['calleeId', 'status'])
@Check('chk_video_calls_status', sqlIn('status', VIDEO_CALL_STATUSES))
@Check('chk_video_calls_participants', '"caller_id" <> "callee_id"')
export class VideoCall {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_video_calls',
  })
  id: string;

  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId: string;

  @ManyToOne(() => Conversation, { nullable: false })
  @JoinColumn({
    name: 'conversation_id',
    foreignKeyConstraintName: 'fk_video_calls_conversation_id',
  })
  conversation?: Relation<Conversation>;

  @Column({ name: 'caller_id', type: 'uuid' })
  callerId: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'caller_id',
    foreignKeyConstraintName: 'fk_video_calls_caller_id',
  })
  caller?: Relation<User>;

  @Column({ name: 'callee_id', type: 'uuid' })
  calleeId: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'callee_id',
    foreignKeyConstraintName: 'fk_video_calls_callee_id',
  })
  callee?: Relation<User>;

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status: VideoCallStatus;

  @Column({ name: 'answered_at', type: 'timestamptz', nullable: true })
  answeredAt: Date | null;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  isActive(): boolean {
    return ACTIVE_VIDEO_CALL_STATUSES.includes(this.status);
  }

  hasParticipant(userId: string): boolean {
    return this.callerId === userId || this.calleeId === userId;
  }

  peerOf(userId: string): string {
    return this.callerId === userId ? this.calleeId : this.callerId;
  }

  /** Thời lượng (giây) của cuộc đã nhận; chưa nhận → 0. */
  durationSeconds(): number {
    if (!this.answeredAt || !this.endedAt) return 0;
    return Math.max(
      0,
      Math.round((this.endedAt.getTime() - this.answeredAt.getTime()) / 1000),
    );
  }

  /** RINGING → ONGOING. */
  accept(at: Date): void {
    this.transitionTo('ONGOING');
    this.answeredAt = at;
  }

  /**
   * Kết thúc theo trạng thái hiện tại, người gây ra và lý do: ONGOING → ENDED; RINGING → CANCELLED (caller bấm / mất
   * kết nối) | DECLINED (callee bấm) | MISSED (hết giờ đổ chuông, callee mất kết nối). Trạng thái cuối → lỗi chuyển.
   */
  finish(byUserId: string | null, at: Date, reason: VideoCallEndReason): void {
    if (this.status === 'ONGOING') {
      this.transitionTo('ENDED');
    } else if (reason === 'TIMEOUT' || byUserId === null) {
      this.transitionTo('MISSED');
    } else if (byUserId === this.callerId) {
      this.transitionTo('CANCELLED');
    } else {
      this.transitionTo(reason === 'DISCONNECT' ? 'MISSED' : 'DECLINED');
    }
    this.endedAt = at;
  }

  private transitionTo(next: VideoCallStatus): void {
    if (!VIDEO_CALL_STATUS_TRANSITIONS[this.status].includes(next)) {
      throw new BusinessRuleError(
        'INVALID_VIDEO_CALL_STATUS_TRANSITION',
        `Không thể chuyển cuộc gọi từ ${this.status} sang ${next}`,
        { from: this.status, to: next },
      );
    }
    this.status = next;
  }
}
