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
import { BusinessRuleError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { DesignVersion } from '../../designs/entities/design-version.entity.js';
import { Project } from '../../projects/entities/project.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { PromptTemplate } from './prompt-template.entity.js';

export const AI_GENERATION_TYPES = [
  'REQUIREMENT_ANALYSIS',
  'STYLE_SUGGESTION',
  'CONCEPT_IMAGE',
  'MOODBOARD',
  'LAYOUT',
  'PRODUCT_VISUALIZATION',
  'DESIGN_VARIATION',
  'CHAT',
  /** v22: gợi ý combo sản phẩm (`ai_recommendations`). */
  'PRODUCT_RECOMMENDATION',
] as const;
export type AiGenerationType = (typeof AI_GENERATION_TYPES)[number];

export const AI_GENERATION_STATUSES = ['PENDING', 'SUCCESS', 'FAILED'] as const;
export type AiGenerationStatus = (typeof AI_GENERATION_STATUSES)[number];

/** `PENDING → SUCCESS | FAILED`; hai trạng thái sau là cuối. */
const AI_GENERATION_TRANSITIONS: Readonly<
  Record<AiGenerationStatus, readonly AiGenerationStatus[]>
> = {
  PENDING: ['SUCCESS', 'FAILED'],
  SUCCESS: [],
  FAILED: [],
};

/** Sản phẩm AI gợi ý trong câu trả lời (giá đọc từ `products` lúc gợi ý, chỉ để hiển thị lại). */
export interface AiSuggestedProduct {
  id: string;
  name: string;
  price: string;
  unit: string;
  categoryName: string | null;
  supplierName: string | null;
  styleNames: string[];
  hasThumbnail: boolean;
}

/** `ai_generations.input` (DB_CONTEXT §5). */
export interface AiGenerationInput {
  text: string;
  imageUrls: string[];
  requirementIds: string[];
  conversationId: string | null;
}

/** `ai_generations.output` (DB_CONTEXT §5). Chat: `structured.products` = thẻ sản phẩm đã gửi cho client. */
export interface AiGenerationOutput {
  text: string;
  images: { url: string }[];
  structured: { products?: AiSuggestedProduct[] } & Record<string, unknown>;
}

/** Mỗi lần gọi AI (DB_CONTEXT §4.7): căn cứ tính hạn mức AI của dự án. */
@Entity({ name: 'ai_generations' })
@Index('idx_ai_generations_project_id_created_at', ['projectId', 'createdAt'])
@Check('chk_ai_generations_type', sqlIn('type', AI_GENERATION_TYPES))
@Check('chk_ai_generations_status', sqlIn('status', AI_GENERATION_STATUSES))
@Check(
  'chk_ai_generations_tokens',
  '"input_tokens" >= 0 AND "output_tokens" >= 0',
)
@Check('chk_ai_generations_cost', '"cost" >= 0')
export class AiGeneration {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_ai_generations',
  })
  id: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => Project, { nullable: false })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_ai_generations_project_id',
  })
  project?: Relation<Project>;

  @Column({ name: 'design_version_id', type: 'uuid', nullable: true })
  designVersionId: string | null;

  @ManyToOne(() => DesignVersion, { nullable: true })
  @JoinColumn({
    name: 'design_version_id',
    foreignKeyConstraintName: 'fk_ai_generations_design_version_id',
  })
  designVersion?: Relation<DesignVersion> | null;

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'requested_by',
    foreignKeyConstraintName: 'fk_ai_generations_requested_by',
  })
  requester?: Relation<User>;

  @Column({ name: 'prompt_template_id', type: 'uuid', nullable: true })
  promptTemplateId: string | null;

  @ManyToOne(() => PromptTemplate, { nullable: true })
  @JoinColumn({
    name: 'prompt_template_id',
    foreignKeyConstraintName: 'fk_ai_generations_prompt_template_id',
  })
  promptTemplate?: Relation<PromptTemplate> | null;

  @Column({ name: 'type', type: 'varchar', length: 30 })
  type: AiGenerationType;

  @Column({ name: 'input', type: 'jsonb' })
  input: AiGenerationInput;

  @Column({ name: 'model_provider', type: 'varchar', length: 30 })
  modelProvider: string;

  @Column({ name: 'model_name', type: 'varchar', length: 100 })
  modelName: string;

  @Column({ name: 'model_params', type: 'jsonb', nullable: true })
  modelParams: Record<string, unknown> | null;

  @Column({ name: 'output', type: 'jsonb', nullable: true })
  output: AiGenerationOutput | null;

  @Column({ name: 'status', type: 'varchar', length: 10 })
  status: AiGenerationStatus;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage: string | null;

  @Column({ name: 'input_tokens', type: 'integer', default: 0 })
  inputTokens: number;

  @Column({ name: 'output_tokens', type: 'integer', default: 0 })
  outputTokens: number;

  /** USD, NUMERIC(12,6) → string. */
  @Column({
    name: 'cost',
    type: 'numeric',
    precision: 12,
    scale: 6,
    default: 0,
  })
  cost: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;

  succeed(
    output: AiGenerationOutput,
    usage: { inputTokens: number; outputTokens: number; cost: string },
    at: Date,
  ): void {
    this.transitionTo('SUCCESS');
    this.output = output;
    this.inputTokens = usage.inputTokens;
    this.outputTokens = usage.outputTokens;
    this.cost = usage.cost;
    this.completedAt = at;
  }

  fail(
    errorMessage: string,
    usage: { inputTokens: number; outputTokens: number; cost: string },
    at: Date,
  ): void {
    this.transitionTo('FAILED');
    this.errorMessage = errorMessage.slice(0, 2000);
    this.inputTokens = usage.inputTokens;
    this.outputTokens = usage.outputTokens;
    this.cost = usage.cost;
    this.completedAt = at;
  }

  private transitionTo(next: AiGenerationStatus): void {
    if (!AI_GENERATION_TRANSITIONS[this.status].includes(next)) {
      throw new BusinessRuleError(
        'INVALID_AI_GENERATION_STATUS_TRANSITION',
        'Không chuyển được trạng thái lượt gọi AI',
        { from: this.status, to: next },
      );
    }
    this.status = next;
  }
}
