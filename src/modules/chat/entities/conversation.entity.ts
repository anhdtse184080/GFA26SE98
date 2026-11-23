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
  Unique,
} from 'typeorm';
import { User } from '../../users/entities/user.entity.js';

/**
 * Hội thoại 1-1 (DB_CONTEXT §4.8, §6 quy tắc 16): mỗi cặp người tối đa 1 dòng, không theo dự án. Cặp lưu theo thứ tự id
 * (`user_a_id < user_b_id`, so chuỗi UUID chữ thường = so byte của Postgres), nên A–B và B–A là một dòng. Không xóa.
 */
@Entity({ name: 'conversations' })
@Unique('uq_conversations_user_a_id_user_b_id', ['userAId', 'userBId'])
@Index('idx_conversations_user_a_id_last_message_at', [
  'userAId',
  'lastMessageAt',
])
@Index('idx_conversations_user_b_id_last_message_at', [
  'userBId',
  'lastMessageAt',
])
@Check('chk_conversations_user_order', '"user_a_id" < "user_b_id"')
export class Conversation {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_conversations',
  })
  id: string;

  @Column({ name: 'user_a_id', type: 'uuid' })
  userAId: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'user_a_id',
    foreignKeyConstraintName: 'fk_conversations_user_a_id',
  })
  userA?: Relation<User>;

  @Column({ name: 'user_b_id', type: 'uuid' })
  userBId: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'user_b_id',
    foreignKeyConstraintName: 'fk_conversations_user_b_id',
  })
  userB?: Relation<User>;

  @Column({ name: 'user_a_last_read_at', type: 'timestamptz', nullable: true })
  userALastReadAt: Date | null;

  @Column({ name: 'user_b_last_read_at', type: 'timestamptz', nullable: true })
  userBLastReadAt: Date | null;

  @Column({ name: 'last_message_at', type: 'timestamptz', nullable: true })
  lastMessageAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /** Cặp id theo thứ tự lưu (`user_a_id`, `user_b_id`). */
  static orderedPair(x: string, y: string): [string, string] {
    const a = x.toLowerCase();
    const b = y.toLowerCase();
    return a < b ? [a, b] : [b, a];
  }

  hasParticipant(userId: string): boolean {
    return this.userAId === userId || this.userBId === userId;
  }

  /** Người còn lại của hội thoại (gọi khi `userId` là một bên). */
  otherParticipantId(userId: string): string {
    return this.userAId === userId ? this.userBId : this.userAId;
  }

  /** Người còn lại, kèm thông tin nếu đã tải quan hệ. */
  otherParticipant(userId: string): User | undefined {
    return this.userAId === userId ? this.userB : this.userA;
  }

  lastReadAtOf(userId: string): Date | null {
    return this.userAId === userId
      ? this.userALastReadAt
      : this.userBLastReadAt;
  }

  markRead(userId: string, at: Date): void {
    if (this.userAId === userId) this.userALastReadAt = at;
    else this.userBLastReadAt = at;
  }
}
