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
import { DesignVersion } from '../../designs/entities/design-version.entity.js';
import { Project } from '../../projects/entities/project.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { Conversation } from './conversation.entity.js';
import { VideoCall } from './video-call.entity.js';

export const MESSAGE_TYPES = ['TEXT', 'FILE', 'SYSTEM'] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

/** Tin nhắn trong hội thoại 1-1 (DB_CONTEXT §4.8). Log trao đổi: không sửa, không xóa. */
@Entity({ name: 'messages' })
@Index('idx_messages_conversation_id_created_at', [
  'conversationId',
  'createdAt',
])
@Index('idx_messages_video_call_id', ['videoCallId'])
@Check('chk_messages_message_type', sqlIn('message_type', MESSAGE_TYPES))
@Check(
  'chk_messages_attachment',
  `("message_type" = 'FILE') = ("attachment_url" IS NOT NULL AND "attachment_name" IS NOT NULL AND "attachment_mime_type" IS NOT NULL AND "attachment_size_bytes" IS NOT NULL)`,
)
@Check(
  'chk_messages_attachment_size_bytes',
  '"attachment_size_bytes" IS NULL OR "attachment_size_bytes" >= 0',
)
export class Message {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'pk_messages' })
  id: string;

  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId: string;

  @ManyToOne(() => Conversation, { nullable: false })
  @JoinColumn({
    name: 'conversation_id',
    foreignKeyConstraintName: 'fk_messages_conversation_id',
  })
  conversation?: Relation<Conversation>;

  @Column({ name: 'sender_id', type: 'uuid' })
  senderId: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'sender_id',
    foreignKeyConstraintName: 'fk_messages_sender_id',
  })
  sender?: Relation<User>;

  /** Ngữ cảnh tùy chọn: dự án liên kết cả hai người lúc gửi. */
  @Column({ name: 'project_id', type: 'uuid', nullable: true })
  projectId: string | null;

  @ManyToOne(() => Project, { nullable: true })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_messages_project_id',
  })
  project?: Relation<Project> | null;

  @Column({ name: 'design_version_id', type: 'uuid', nullable: true })
  designVersionId: string | null;

  @ManyToOne(() => DesignVersion, { nullable: true })
  @JoinColumn({
    name: 'design_version_id',
    foreignKeyConstraintName: 'fk_messages_design_version_id',
  })
  designVersion?: Relation<DesignVersion> | null;

  @Column({ name: 'message_type', type: 'varchar', length: 10 })
  messageType: MessageType;

  @Column({ name: 'content', type: 'text' })
  content: string;

  /** Khóa FileStorage (`chat/<conversationId>/<messageId>.<ext>`), không phải URL công khai. */
  @Column({
    name: 'attachment_url',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  attachmentUrl: string | null;

  @Column({
    name: 'attachment_name',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  attachmentName: string | null;

  @Column({
    name: 'attachment_mime_type',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  attachmentMimeType: string | null;

  /** BIGINT → string. */
  @Column({ name: 'attachment_size_bytes', type: 'bigint', nullable: true })
  attachmentSizeBytes: string | null;

  @Column({ name: 'video_call_id', type: 'uuid', nullable: true })
  videoCallId: string | null;

  @ManyToOne(() => VideoCall, { nullable: true })
  @JoinColumn({
    name: 'video_call_id',
    foreignKeyConstraintName: 'fk_messages_video_call_id',
  })
  videoCall?: Relation<VideoCall> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
