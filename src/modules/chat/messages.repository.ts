import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { TransactionContext } from '../../database/transaction-context.js';
import { Message } from './entities/message.entity.js';

export type NewMessage = Pick<
  Message,
  | 'conversationId'
  | 'senderId'
  | 'projectId'
  | 'designVersionId'
  | 'messageType'
  | 'content'
  | 'attachmentUrl'
  | 'attachmentName'
  | 'attachmentMimeType'
  | 'attachmentSizeBytes'
  | 'videoCallId'
> & { id?: string };

/** `messages`: log trao đổi, không có `update` / `delete`. */
@Injectable()
export class MessagesRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(Message);
  }

  /** Ghi tin rồi đọc lại kèm người gửi (để trả API / đẩy socket). */
  async create(message: NewMessage): Promise<Message> {
    const saved = await this.repo.save(this.repo.create(message));
    return this.repo.findOneOrFail({
      where: { id: saved.id },
      relations: { sender: true, project: true },
    });
  }

  findById(id: string): Promise<Message | null> {
    return this.repo.findOne({ where: { id } });
  }

  /**
   * Trang tin của hội thoại, mới trước. `before`: chỉ lấy tin cũ hơn tin này (theo `created_at`, rồi `id`).
   * Lấy `limit + 1` dòng để biết còn trang sau.
   */
  async findPage(
    conversationId: string,
    before: Message | null,
    limit: number,
  ): Promise<{ items: Message[]; hasMore: boolean }> {
    const qb = this.repo
      .createQueryBuilder('m')
      .innerJoinAndSelect('m.sender', 's')
      .leftJoinAndSelect('m.project', 'p')
      .where('m.conversationId = :conversationId', { conversationId });
    if (before) {
      qb.andWhere(
        '(m.created_at < :beforeAt OR (m.created_at = :beforeAt AND m.id < :beforeId))',
        { beforeAt: before.createdAt, beforeId: before.id },
      );
    }
    // `take` + join: TypeORM cần đường dẫn property (không phải tên cột) trong ORDER BY.
    const rows = await qb
      .orderBy('m.createdAt', 'DESC')
      .addOrderBy('m.id', 'DESC')
      .take(limit + 1)
      .getMany();
    return { items: rows.slice(0, limit), hasMore: rows.length > limit };
  }

  /** Tin mới nhất của từng hội thoại, kèm người gửi. */
  async findLatestByConversations(
    conversationIds: readonly string[],
  ): Promise<Map<string, Message>> {
    if (!conversationIds.length) return new Map();
    const rows: { id: string }[] = await this.tx.manager.query(
      `SELECT DISTINCT ON (conversation_id) id
       FROM messages
       WHERE conversation_id = ANY($1::uuid[])
       ORDER BY conversation_id, created_at DESC, id DESC`,
      [[...conversationIds]],
    );
    if (!rows.length) return new Map();
    const messages = await this.repo.find({
      where: { id: In(rows.map((r) => r.id)) },
      relations: { sender: true, project: true },
    });
    return new Map(messages.map((m) => [m.conversationId, m]));
  }

  /** Số tin của bên kia mà `userId` chưa đọc (sau mốc đã đọc của `userId`), theo hội thoại. */
  async countUnread(
    userId: string,
    conversationIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (!conversationIds.length) return new Map();
    const rows: { conversation_id: string; n: number }[] =
      await this.tx.manager.query(
        `SELECT m.conversation_id, count(*)::int AS n
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         WHERE m.conversation_id = ANY($2::uuid[])
           AND m.sender_id <> $1
           AND m.created_at > COALESCE(
             CASE WHEN c.user_a_id = $1 THEN c.user_a_last_read_at ELSE c.user_b_last_read_at END,
             '-infinity'::timestamptz)
         GROUP BY m.conversation_id`,
        [userId, [...conversationIds]],
      );
    return new Map(rows.map((r) => [r.conversation_id, r.n]));
  }
}
