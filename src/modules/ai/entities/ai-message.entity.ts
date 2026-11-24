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
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { AiConversation } from './ai-conversation.entity.js';
import { AiGeneration } from './ai-generation.entity.js';

export const AI_MESSAGE_ROLES = ['USER', 'ASSISTANT'] as const;
export type AiMessageRole = (typeof AI_MESSAGE_ROLES)[number];

/** `ai_messages.attachments`: ảnh / file gửi kèm (chưa dùng ở v20). */
export interface AiMessageAttachment {
  url: string;
  mimeType: string;
}

/** Tin trong hội thoại AI (DB_CONTEXT §4.7). Log trao đổi: không sửa, không xóa. */
@Entity({ name: 'ai_messages' })
@Index('idx_ai_messages_conversation_id_created_at', [
  'conversationId',
  'createdAt',
])
@Check('chk_ai_messages_role', sqlIn('role', AI_MESSAGE_ROLES))
export class AiMessage {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_ai_messages',
  })
  id: string;

  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId: string;

  @ManyToOne(() => AiConversation, { nullable: false })
  @JoinColumn({
    name: 'conversation_id',
    foreignKeyConstraintName: 'fk_ai_messages_conversation_id',
  })
  conversation?: Relation<AiConversation>;

  @Column({ name: 'role', type: 'varchar', length: 10 })
  role: AiMessageRole;

  @Column({ name: 'content', type: 'text' })
  content: string;

  @Column({ name: 'attachments', type: 'jsonb', nullable: true })
  attachments: AiMessageAttachment[] | null;

  /** Tin ASSISTANT: lượt gọi AI tạo ra nó. */
  @Column({ name: 'generation_id', type: 'uuid', nullable: true })
  generationId: string | null;

  @ManyToOne(() => AiGeneration, { nullable: true })
  @JoinColumn({
    name: 'generation_id',
    foreignKeyConstraintName: 'fk_ai_messages_generation_id',
  })
  generation?: Relation<AiGeneration> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
