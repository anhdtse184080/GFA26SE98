import { Injectable } from '@nestjs/common';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { TransactionContext } from '../../database/transaction-context.js';
import { AiConversation } from './entities/ai-conversation.entity.js';
import { AiMessage } from './entities/ai-message.entity.js';

export type NewAiMessage = Pick<
  AiMessage,
  'conversationId' | 'role' | 'content' | 'attachments' | 'generationId'
>;

/** `ai_conversations` + `ai_messages` (log trao đổi: không có `delete`, tin không sửa). */
@Injectable()
export class AiConversationsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(AiConversation);
  }

  private get messageRepo() {
    return this.tx.manager.getRepository(AiMessage);
  }

  create(
    conversation: Pick<AiConversation, 'projectId' | 'createdBy' | 'title'>,
  ): Promise<AiConversation> {
    return this.repo.save(this.repo.create(conversation));
  }

  findById(id: string): Promise<AiConversation | null> {
    return this.repo.findOne({ where: { id } });
  }

  save(conversation: AiConversation): Promise<AiConversation> {
    return this.repo.save(conversation);
  }

  /** Hội thoại của một người trong dự án, có tin mới nhất trước. */
  async findPageByCreator(
    projectId: string,
    createdBy: string,
    page: PageRequest,
  ): Promise<Paginated<AiConversation>> {
    const [items, total] = await this.repo.findAndCount({
      where: { projectId, createdBy },
      order: { updatedAt: 'DESC', id: 'DESC' },
      skip: (page.page - 1) * page.limit,
      take: page.limit,
    });
    return { items, page: page.page, limit: page.limit, total };
  }

  createMessage(message: NewAiMessage): Promise<AiMessage> {
    return this.messageRepo.save(this.messageRepo.create(message));
  }

  findMessageById(id: string): Promise<AiMessage | null> {
    return this.messageRepo.findOne({ where: { id } });
  }

  /** Tin (cũ nhất) của hội thoại có ảnh đính kèm `attachmentId` (v23: chọn ảnh để sửa tiếp). */
  findMessageWithAttachment(
    conversationId: string,
    attachmentId: string,
  ): Promise<AiMessage | null> {
    return this.messageRepo
      .createQueryBuilder('m')
      .where('m.conversationId = :conversationId', { conversationId })
      .andWhere('m.attachments @> :match::jsonb', {
        match: JSON.stringify([{ id: attachmentId }]),
      })
      .orderBy('m.createdAt', 'ASC')
      .getOne();
  }

  /**
   * Trang tin, mới trước, kèm lượt gọi AI (tin ASSISTANT: thẻ sản phẩm ở `output`). `before`: chỉ lấy tin cũ hơn tin
   * này. Lấy `limit + 1` dòng để biết còn trang sau.
   */
  async findMessagePage(
    conversationId: string,
    before: AiMessage | null,
    limit: number,
  ): Promise<{ items: AiMessage[]; hasMore: boolean }> {
    const qb = this.messageRepo
      .createQueryBuilder('m')
      .leftJoinAndSelect('m.generation', 'g')
      .where('m.conversationId = :conversationId', { conversationId });
    if (before) {
      qb.andWhere(
        '(m.created_at < :beforeAt OR (m.created_at = :beforeAt AND m.id < :beforeId))',
        { beforeAt: before.createdAt, beforeId: before.id },
      );
    }
    const rows = await qb
      .orderBy('m.createdAt', 'DESC')
      .addOrderBy('m.id', 'DESC')
      .take(limit + 1)
      .getMany();
    return { items: rows.slice(0, limit), hasMore: rows.length > limit };
  }

  /** `limit` tin gần nhất, cũ trước (lịch sử gửi cho model). */
  async findRecentMessages(
    conversationId: string,
    limit: number,
  ): Promise<AiMessage[]> {
    const rows = await this.messageRepo.find({
      where: { conversationId },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: limit,
    });
    return rows.reverse();
  }
}
