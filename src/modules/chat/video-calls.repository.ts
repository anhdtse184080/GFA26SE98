import { Injectable } from '@nestjs/common';
import { In, LessThan } from 'typeorm';
import { TransactionContext } from '../../database/transaction-context.js';
import {
  ACTIVE_VIDEO_CALL_STATUSES,
  VideoCall,
} from './entities/video-call.entity.js';

export type NewVideoCall = Pick<
  VideoCall,
  'conversationId' | 'callerId' | 'calleeId' | 'status'
>;

/** `video_calls`: log cuộc gọi, không có `delete`. */
@Injectable()
export class VideoCallsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(VideoCall);
  }

  create(call: NewVideoCall): Promise<VideoCall> {
    return this.repo.save(this.repo.create(call));
  }

  findById(id: string): Promise<VideoCall | null> {
    return this.repo.findOne({ where: { id } });
  }

  /** Khóa dòng để đổi trạng thái (gọi trong transaction). */
  findByIdForUpdate(id: string): Promise<VideoCall | null> {
    return this.repo.findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /**
   * Khóa "máy" của các user tới hết transaction hiện tại (advisory lock theo user id, xếp thứ tự để không deadlock):
   * hai lần gọi đồng thời liên quan cùng một người chạy nối tiếp, lần sau thấy cuộc gọi của lần trước (`USER_BUSY`).
   * Phải gọi trong transaction.
   */
  async lockUsers(userIds: readonly string[]): Promise<void> {
    const keys = [...new Set(userIds.map((id) => id.toLowerCase()))].sort();
    for (const id of keys) {
      await this.tx.manager.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
        [`video_call_user:${id}`],
      );
    }
  }

  /** Có cuộc gọi RINGING / ONGOING mà một trong các user là caller hoặc callee. */
  existsActiveForUsers(userIds: readonly string[]): Promise<boolean> {
    const status = In([...ACTIVE_VIDEO_CALL_STATUSES]);
    const ids = In([...userIds]);
    return this.repo.exists({
      where: [
        { status, callerId: ids },
        { status, calleeId: ids },
      ],
    });
  }

  /** id các cuộc RINGING / ONGOING của user. */
  async findActiveIdsOfUser(userId: string): Promise<string[]> {
    const status = In([...ACTIVE_VIDEO_CALL_STATUSES]);
    const rows = await this.repo.find({
      select: { id: true },
      where: [
        { status, callerId: userId },
        { status, calleeId: userId },
      ],
    });
    return rows.map((r) => r.id);
  }

  /** id các cuộc còn đổ chuông từ trước `cutoff`. */
  async findRingingIdsCreatedBefore(cutoff: Date): Promise<string[]> {
    const rows = await this.repo.find({
      select: { id: true },
      where: { status: 'RINGING', createdAt: LessThan(cutoff) },
    });
    return rows.map((r) => r.id);
  }

  /** id mọi cuộc RINGING / ONGOING (dọn khi app khởi động). */
  async findAllActiveIds(): Promise<string[]> {
    const rows = await this.repo.find({
      select: { id: true },
      where: { status: In([...ACTIVE_VIDEO_CALL_STATUSES]) },
    });
    return rows.map((r) => r.id);
  }

  save(call: VideoCall): Promise<VideoCall> {
    return this.repo.save(call);
  }
}
