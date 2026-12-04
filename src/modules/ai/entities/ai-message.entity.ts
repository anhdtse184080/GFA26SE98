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

export const AI_ATTACHMENT_SOURCES = ['UPLOAD', 'AI'] as const;
export type AiAttachmentSource = (typeof AI_ATTACHMENT_SOURCES)[number];

/**
 * `ai_messages.attachments` (v23): ảnh phòng khách gửi (`UPLOAD`, tin USER) hoặc ảnh AI vẽ lại theo phong cách (`AI`,
 * tin ASSISTANT). Tin USER sửa tiếp trên ảnh có sẵn thì tham chiếu ảnh đó (cùng `id`, `url`), không chép file.
 */
export interface AiMessageAttachment {
  /** Id ảnh, dùng ở `GET /ai-messages/:id/attachments/:attachmentId` và `baseImageId`. */
  id: string;
  /** Khóa FileStorage (`ai-conversations/<conversationId>/<id>.jpg`), không trả ra API. */
  url: string;
  mimeType: string;
  sizeBytes: number;
  source: AiAttachmentSource;
  /** Ảnh AI: phong cách đã dùng (sửa tiếp thì giữ phong cách này). */
  styleId: string | null;
  /** Ảnh AI: ảnh nền đã sửa. */
  baseAttachmentId: string | null;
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
