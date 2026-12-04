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
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity.js';

/** Mã prompt hệ thống dùng (seed sẵn). */
export const PROMPT_TEMPLATE_CODES = {
  /** Customer: tư vấn phong cách thiết kế. */
  CHAT_STYLE_ADVISOR: 'CHAT_STYLE_ADVISOR',
  /** Designer / Staff / Admin: gợi ý sản phẩm từ catalog. */
  CHAT_PRODUCT_ADVISOR: 'CHAT_PRODUCT_ADVISOR',
  /** RAG: viết phần ngữ cảnh cho chunk sản phẩm trước khi embed (soạn ở `ai-knowledge/prompts/*.md`). */
  PRODUCT_KNOWLEDGE_ENRICHMENT: 'PRODUCT_KNOWLEDGE_ENRICHMENT',
  /** Designer: xếp hạng + viết lý do cho các combo sản phẩm hệ thống đã ghép (v22, `ai-knowledge/prompts/*.md`). */
  PRODUCT_COMBO_RECOMMENDATION: 'PRODUCT_COMBO_RECOMMENDATION',
  /** Customer: vẽ lại ảnh phòng theo phong cách (v23, `ai-knowledge/prompts/*.md`). */
  ROOM_IMAGE_RESTYLE: 'ROOM_IMAGE_RESTYLE',
  /** Customer: sửa tiếp ảnh AI đã vẽ theo yêu cầu, giữ phong cách (v23). */
  ROOM_IMAGE_REFINE: 'ROOM_IMAGE_REFINE',
} as const;

/**
 * Thư viện prompt (DB_CONTEXT §4.7). Mỗi `code` tối đa 1 bản active (index `uq_prompt_templates_code_active`).
 * `template` có biến dạng `{{tenBien}}` (liệt kê ở `variables`).
 */
@Entity({ name: 'prompt_templates' })
@Unique('uq_prompt_templates_code_version', ['code', 'version'])
@Index('uq_prompt_templates_code_active', ['code'], {
  unique: true,
  where: '"is_active"',
})
@Check('chk_prompt_templates_version', '"version" > 0')
export class PromptTemplate {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_prompt_templates',
  })
  id: string;

  @Column({ name: 'code', type: 'varchar', length: 50 })
  code: string;

  @Column({ name: 'version', type: 'integer' })
  version: number;

  @Column({ name: 'purpose', type: 'varchar', length: 255 })
  purpose: string;

  @Column({ name: 'template', type: 'text' })
  template: string;

  /** Tên các biến trong `template`. */
  @Column({ name: 'variables', type: 'jsonb', default: () => "'[]'" })
  variables: string[];

  @Column({ name: 'model_provider', type: 'varchar', length: 30 })
  modelProvider: string;

  @Column({ name: 'model_name', type: 'varchar', length: 100 })
  modelName: string;

  @Column({ name: 'is_active', type: 'boolean', default: false })
  isActive: boolean;

  @Column({ name: 'updated_by', type: 'uuid' })
  updatedBy: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'updated_by',
    foreignKeyConstraintName: 'fk_prompt_templates_updated_by',
  })
  updater?: Relation<User>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  /** Thay `{{biến}}` bằng giá trị; biến không có giá trị → chuỗi rỗng. */
  render(values: Readonly<Record<string, string>>): string {
    return this.template.replace(
      /\{\{(\w+)\}\}/g,
      (_m, name: string) => values[name] ?? '',
    );
  }
}
