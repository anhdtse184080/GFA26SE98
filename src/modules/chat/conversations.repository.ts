import { Injectable } from '@nestjs/common';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { TransactionContext } from '../../database/transaction-context.js';
import { Conversation } from './entities/conversation.entity.js';

/** `conversations`. Không có `delete`. */
@Injectable()
export class ConversationsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(Conversation);
  }

  /** Kèm hai người (và hồ sơ supplier để hiện tên công ty). */
  findById(id: string): Promise<Conversation | null> {
    return this.repo.findOne({
      where: { id },
      relations: {
        userA: { supplierProfile: true },
        userB: { supplierProfile: true },
      },
    });
  }

  /**
   * Hội thoại của cặp (`userAId < userBId`); chưa có thì tạo. `created` = dòng vừa được tạo bởi lần gọi này
   * (hai lần gọi đồng thời: một bên tạo, bên kia đọc lại).
   */
  async findOrCreate(
    userAId: string,
    userBId: string,
  ): Promise<{ conversation: Conversation; created: boolean }> {
    const inserted = await this.repo
      .createQueryBuilder()
      .insert()
      .values({ userAId, userBId })
      .orIgnore()
      .returning('id')
      .execute();
    const created = inserted.raw.length > 0;
    const conversation = await this.repo.findOneOrFail({
      where: { userAId, userBId },
      relations: {
        userA: { supplierProfile: true },
        userB: { supplierProfile: true },
      },
    });
    return { conversation, created };
  }

  /** Hội thoại của user, có tin mới nhất trước; hội thoại chưa có tin xếp sau, mới tạo trước. */
  async findPageForUser(
    userId: string,
    page: PageRequest,
  ): Promise<Paginated<Conversation>> {
    const [items, total] = await this.repo
      .createQueryBuilder('c')
      .innerJoinAndSelect('c.userA', 'ua')
      .leftJoinAndSelect('ua.supplierProfile', 'uasp')
      .innerJoinAndSelect('c.userB', 'ub')
      .leftJoinAndSelect('ub.supplierProfile', 'ubsp')
      .where('(c.userAId = :userId OR c.userBId = :userId)', { userId })
      // `skip/take` + join: ORDER BY phải là đường dẫn property (không dùng biểu thức).
      .orderBy('c.lastMessageAt', 'DESC', 'NULLS LAST')
      .addOrderBy('c.createdAt', 'DESC')
      .addOrderBy('c.id', 'ASC')
      .skip((page.page - 1) * page.limit)
      .take(page.limit)
      .getManyAndCount();
    return { items, page: page.page, limit: page.limit, total };
  }

  /** id hội thoại của `userId` với từng người trong `otherIds` (người chưa có hội thoại thì không có trong Map). */
  async findIdsWithUsers(
    userId: string,
    otherIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (!otherIds.length) return new Map();
    const rows: { id: string; other_id: string }[] =
      await this.tx.manager.query(
        `SELECT c.id, CASE WHEN c.user_a_id = $1 THEN c.user_b_id ELSE c.user_a_id END AS other_id
         FROM conversations c
         WHERE (c.user_a_id = $1 AND c.user_b_id = ANY($2::uuid[]))
            OR (c.user_b_id = $1 AND c.user_a_id = ANY($2::uuid[]))`,
        [userId, [...otherIds]],
      );
    return new Map(rows.map((r) => [r.other_id, r.id]));
  }

  /** Mốc tin mới nhất; không lùi mốc khi các tin ghi không theo thứ tự. */
  async updateLastMessageAt(id: string, at: Date): Promise<void> {
    await this.tx.manager.query(
      `UPDATE conversations SET last_message_at = GREATEST(COALESCE(last_message_at, $2), $2) WHERE id = $1`,
      [id, at],
    );
  }

  /** Mốc đã đọc của một bên (cột theo vị trí của user trong cặp); không lùi mốc. */
  async updateReadMarker(
    conversation: Conversation,
    userId: string,
    at: Date,
  ): Promise<void> {
    const column =
      conversation.userAId === userId
        ? 'user_a_last_read_at'
        : 'user_b_last_read_at';
    await this.tx.manager.query(
      `UPDATE conversations SET ${column} = GREATEST(COALESCE(${column}, $2), $2) WHERE id = $1`,
      [conversation.id, at],
    );
  }
}
