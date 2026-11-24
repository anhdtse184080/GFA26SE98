import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  UpdateDateColumn,
} from 'typeorm';
import { Project } from '../../projects/entities/project.entity.js';
import { User } from '../../users/entities/user.entity.js';

/** Số ký tự tối đa của tiêu đề tự đặt từ câu hỏi đầu tiên. */
const AUTO_TITLE_LENGTH = 60;

/**
 * Hội thoại với trợ lý AI trong một dự án (DB_CONTEXT §4.7). Chỉ người tạo xem được (v20). Không xóa.
 * `updated_at` = lúc có tin mới nhất (sắp xếp danh sách).
 */
@Entity({ name: 'ai_conversations' })
@Index('idx_ai_conversations_project_id_created_by_updated_at', [
  'projectId',
  'createdBy',
  'updatedAt',
])
export class AiConversation {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_ai_conversations',
  })
  id: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => Project, { nullable: false })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_ai_conversations_project_id',
  })
  project?: Relation<Project>;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'created_by',
    foreignKeyConstraintName: 'fk_ai_conversations_created_by',
  })
  creator?: Relation<User>;

  @Column({ name: 'title', type: 'varchar', length: 255, nullable: true })
  title: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  /** Có tin mới: chưa có tiêu đề thì lấy từ câu hỏi đầu tiên. */
  touch(firstQuestion: string, at: Date): void {
    if (!this.title) {
      const oneLine = firstQuestion.replace(/\s+/g, ' ').trim();
      this.title =
        oneLine.length > AUTO_TITLE_LENGTH
          ? `${oneLine.slice(0, AUTO_TITLE_LENGTH - 1)}…`
          : oneLine;
    }
    this.updatedAt = at;
  }
}
