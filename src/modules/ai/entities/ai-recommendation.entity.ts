import { Decimal } from 'decimal.js';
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
import { BadRequestError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { DesignVersion } from '../../designs/entities/design-version.entity.js';
import { Project } from '../../projects/entities/project.entity.js';
import { AiGeneration } from './ai-generation.entity.js';

export const AI_RECOMMENDATION_TYPES = [
  'PRODUCT_COMBO',
  'ALTERNATIVE_PRODUCT',
  'COST_OPTIMIZATION',
] as const;
export type AiRecommendationType = (typeof AI_RECOMMENDATION_TYPES)[number];

/** Ba phương án của một lần gợi ý combo (thứ tự sinh; LLM có thể xếp lại). */
export const COMBO_VARIANTS = ['BALANCED', 'SAVING', 'PREMIUM'] as const;
export type ComboVariant = (typeof COMBO_VARIANTS)[number];

/** `ai_recommendations.constraints` (DB_CONTEXT §5, v22 thêm phạm vi + ngân sách phần gợi ý). Tiền: chuỗi VND. */
export interface RecommendationConstraints {
  categoryIds: string[];
  styleId: string | null;
  colors: string[];
  budgetMin: string;
  budgetMax: string;
  tolerancePercent: string;
  roomId: string | null;
  note: string | null;
  includeChosen: boolean;
  /** Ngân sách cho các món trong phạm vi: Designer nhập (`REQUEST`) hoặc chia từ ngân sách dự án (`PROJECT`). */
  scopeBudget: string;
  budgetSource: 'PROJECT' | 'REQUEST';
  /** Ngân sách dự án còn cho sản phẩm = giới hạn − phí thiết kế − món đã chọn ngoài phạm vi (có thể âm). */
  projectRemaining: string;
  /** Món trong phạm vi không tìm được sản phẩm nào phù hợp (không có trong combo). */
  unfilledElementIds: string[];
}

/** Một dòng của phương án: một sản phẩm cho một nhóm món giống nhau (cùng phòng, danh mục, block). */
export interface RecommendationItem {
  productId: string;
  productName: string;
  /** Giá lúc gợi ý (tham khảo; giá chính thức đọc lại từ `products`). */
  priceAtRecommend: string;
  quantity: number;
  elementIds: string[];
}

/** `ai_recommendations.candidates[]` (DB_CONTEXT §5, v22 thêm `label`, `withinBudget`, `items[].elementIds`). */
export interface RecommendationCandidate {
  label: ComboVariant;
  items: RecommendationItem[];
  totalPrice: string;
  /** Chất lượng 0..1 (liên quan + hài hòa + phong cách), không tính giá. */
  score: number;
  withinBudget: boolean;
  reason: string;
}

// ---------- Ghép combo (hàm thuần) ----------

/** Thuộc tính một sản phẩm dùng để chấm độ hài hòa. */
export interface ComboFeatures {
  colorFamilies: readonly string[];
  materialFamilies: readonly string[];
  embedding: readonly number[] | null;
}

export interface ComboOption extends ComboFeatures {
  productId: string;
  productName: string;
  price: string;
  /** Độ liên quan với nhu cầu của slot, 0..1. */
  relevance: number;
  /** Có phong cách khách ưa thích. */
  styleMatch: boolean;
}

export interface ComboSlot {
  elementIds: string[];
  quantity: number;
  /** Ngân sách mềm của slot (VND). */
  budget: string;
  options: ComboOption[];
}

export interface AssembledCombo {
  label: ComboVariant;
  items: RecommendationItem[];
  /** Sản phẩm chọn cho từng item (cùng thứ tự), để viết lý do. */
  picks: ComboOption[];
  totalPrice: string;
  score: number;
  withinBudget: boolean;
}

const BEAM_WIDTH = 30;
const W_RELEVANCE = 0.5;
const W_HARMONY = 0.35;
const W_STYLE = 0.15;
const W_OVER_BUDGET = 2;
const W_PRICE_SAVING = 0.3;
const PREMIUM_BUDGET_FACTOR = 1.15;
/** Phương án tiết kiệm phải đạt ít nhất tỉ lệ này điểm chất lượng của phương án cân bằng. */
const SAVING_MIN_QUALITY_RATIO = 0.8;
/** Điểm hài hòa khi không có căn cứ (thiếu nhóm thuộc tính / embedding). */
const NEUTRAL_HARMONY = 0.5;

interface BeamState {
  picks: number[];
  total: Decimal;
  budget: Decimal;
  maxTotal: Decimal;
  relevance: number;
  style: number;
  harmony: number;
  pairs: number;
}

/**
 * Gợi ý của AI cho Designer (DB_CONTEXT §4.7, v22: chỉ `PRODUCT_COMBO`): các phương án sản phẩm cho một nhóm món của
 * một version. Giá trong `candidates` chỉ để tham khảo; giá chính thức luôn đọc từ `products`. Không xóa.
 */
@Entity({ name: 'ai_recommendations' })
@Index('idx_ai_recommendations_design_version_id_created_at', [
  'designVersionId',
  'createdAt',
])
@Check('chk_ai_recommendations_type', sqlIn('type', AI_RECOMMENDATION_TYPES))
@Check(
  'chk_ai_recommendations_accepted_candidate_index',
  '"accepted_candidate_index" IS NULL OR "accepted_candidate_index" >= 0',
)
export class AiRecommendation {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_ai_recommendations',
  })
  id: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => Project, { nullable: false })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_ai_recommendations_project_id',
  })
  project?: Relation<Project>;

  @Column({ name: 'design_version_id', type: 'uuid' })
  designVersionId: string;

  @ManyToOne(() => DesignVersion, { nullable: false })
  @JoinColumn({
    name: 'design_version_id',
    foreignKeyConstraintName: 'fk_ai_recommendations_design_version_id',
  })
  designVersion?: Relation<DesignVersion>;

  /** Lượt gọi LLM xếp hạng / viết lý do; null khi LLM lỗi (lý do theo mẫu, không tính lượt). */
  @Column({ name: 'generation_id', type: 'uuid', nullable: true })
  generationId: string | null;

  @ManyToOne(() => AiGeneration, { nullable: true })
  @JoinColumn({
    name: 'generation_id',
    foreignKeyConstraintName: 'fk_ai_recommendations_generation_id',
  })
  generation?: Relation<AiGeneration> | null;

  @Column({ name: 'type', type: 'varchar', length: 30 })
  type: AiRecommendationType;

  @Column({ name: 'design_element_ids', type: 'uuid', array: true })
  designElementIds: string[];

  @Column({ name: 'constraints', type: 'jsonb' })
  constraints: RecommendationConstraints;

  @Column({ name: 'candidates', type: 'jsonb' })
  candidates: RecommendationCandidate[];

  @Column({
    name: 'accepted_candidate_index',
    type: 'smallint',
    nullable: true,
  })
  acceptedCandidateIndex: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /**
   * Designer chọn một phương án (chọn lại được).
   * @throws BadRequestError `INVALID_CANDIDATE_INDEX`
   */
  accept(index: number): RecommendationCandidate {
    const candidate = this.candidates[index];
    if (!candidate) {
      throw new BadRequestError(
        'INVALID_CANDIDATE_INDEX',
        'Không có phương án này trong gợi ý',
        { candidateIndex: index, candidates: this.candidates.length },
      );
    }
    this.acceptedCandidateIndex = index;
    return candidate;
  }

  /** Cặp (món, sản phẩm) có trong một phương án của gợi ý. */
  proposes(elementId: string, productId: string): boolean {
    return this.candidates.some((c) =>
      c.items.some(
        (i) => i.productId === productId && i.elementIds.includes(elementId),
      ),
    );
  }

  /**
   * Ghép tối đa 3 phương án (cân bằng; tiết kiệm: rẻ hơn, điểm ≥ 80%; nâng cấp: đắt hơn, tới 115% ngân sách) từ ứng viên của từng slot bằng beam search. Điểm chất
   * lượng = liên quan + hài hòa (nhóm màu / chất liệu, embedding giữa các món và với `anchors` = món đã chọn cùng phòng)
   * + khớp phong cách; trừ điểm khi vượt ngân sách. Các phương án khác nhau ít nhất 1/3 số slot. Slot không có ứng
   * viên bị bỏ qua.
   */
  static assembleCombos(
    slots: readonly ComboSlot[],
    anchors: readonly ComboFeatures[],
  ): AssembledCombo[] {
    const order = slots
      .filter((s) => s.options.length > 0)
      .sort((a, b) => new Decimal(b.budget).cmp(a.budget));
    if (!order.length) return [];
    const harmony = harmonyCache();

    const run = (variant: ComboVariant): BeamState[] => {
      let beam: BeamState[] = [
        {
          picks: [],
          total: new Decimal(0),
          budget: new Decimal(0),
          maxTotal: new Decimal(0),
          relevance: 0,
          style: 0,
          harmony: 0,
          pairs: 0,
        },
      ];
      order.forEach((slot, depth) => {
        const maxPrice = slot.options.reduce(
          (max, o) => Decimal.max(max, o.price),
          new Decimal(0),
        );
        const next: BeamState[] = [];
        for (const state of beam) {
          slot.options.forEach((option, index) => {
            let harmonySum = 0;
            let pairs = 0;
            for (let d = 0; d < depth; d++) {
              harmonySum += harmony(order[d].options[state.picks[d]], option);
              pairs += 1;
            }
            for (const anchor of anchors) {
              harmonySum += harmony(anchor, option);
              pairs += 1;
            }
            next.push({
              picks: [...state.picks, index],
              total: state.total.plus(
                new Decimal(option.price).times(slot.quantity),
              ),
              budget: state.budget.plus(slot.budget),
              maxTotal: state.maxTotal.plus(maxPrice.times(slot.quantity)),
              relevance: state.relevance + option.relevance,
              style: state.style + (option.styleMatch ? 1 : 0),
              harmony: state.harmony + harmonySum,
              pairs: state.pairs + pairs,
            });
          });
        }
        beam = next
          .map((s) => ({ s, v: objective(s, variant) }))
          .sort((a, b) => b.v - a.v)
          .slice(0, BEAM_WIDTH)
          .map((x) => x.s);
      });
      return beam;
    };

    const minDiff = Math.max(1, Math.ceil(order.length / 3));
    const differs = (a: BeamState, b: BeamState) =>
      a.picks.filter((p, i) => p !== b.picks[i]).length >= minDiff;

    const balanced = run('BALANCED')[0];
    const chosen: { variant: ComboVariant; state: BeamState }[] = [
      { variant: 'BALANCED', state: balanced },
    ];
    const bestQuality = quality(balanced);
    const saving = run('SAVING').find(
      (s) =>
        differs(s, balanced) &&
        quality(s) >= bestQuality * SAVING_MIN_QUALITY_RATIO &&
        s.total.lt(balanced.total),
    );
    if (saving) chosen.push({ variant: 'SAVING', state: saving });
    // Nâng cấp phải đắt hơn bản cân bằng (không thì nhãn gây hiểu nhầm) và khác các bản đã chọn.
    const premium = run('PREMIUM').find(
      (s) =>
        s.total.gt(balanced.total) && chosen.every((c) => differs(s, c.state)),
    );
    if (premium) chosen.push({ variant: 'PREMIUM', state: premium });

    return chosen.map(({ variant, state }) => {
      const picks = state.picks.map((p, i) => order[i].options[p]);
      return {
        label: variant,
        picks,
        items: picks.map((option, i) => ({
          productId: option.productId,
          productName: option.productName,
          priceAtRecommend: new Decimal(option.price).toFixed(2),
          quantity: order[i].quantity,
          elementIds: [...order[i].elementIds],
        })),
        totalPrice: state.total.toFixed(2),
        score: Math.round(quality(state) * 10_000) / 10_000,
        withinBudget: state.total.lte(state.budget),
      };
    });
  }
}

/** Chất lượng 0..1 của một (phần) combo, không tính giá. */
function quality(s: BeamState): number {
  const n = s.picks.length || 1;
  const harmony = s.pairs ? s.harmony / s.pairs : NEUTRAL_HARMONY;
  return (
    (W_RELEVANCE * s.relevance) / n +
    W_HARMONY * harmony +
    (W_STYLE * s.style) / n
  );
}

/** Mức vượt ngân sách (tỉ lệ); ngân sách 0 mà có tiền → 1. */
function overBudget(s: BeamState, factor: number): number {
  if (s.budget.lte(0)) return s.total.gt(0) ? 1 : 0;
  return Math.max(0, s.total.div(s.budget.times(factor)).toNumber() - 1);
}

function objective(s: BeamState, variant: ComboVariant): number {
  const q = quality(s);
  if (variant === 'PREMIUM') {
    return q - W_OVER_BUDGET * overBudget(s, PREMIUM_BUDGET_FACTOR);
  }
  const base = q - W_OVER_BUDGET * overBudget(s, 1);
  if (variant === 'BALANCED') return base;
  const priceRatio = s.maxTotal.gt(0) ? s.total.div(s.maxTotal).toNumber() : 0;
  return base - W_PRICE_SAVING * priceRatio;
}

/** Hài hòa 0..1 giữa hai sản phẩm: nhóm màu, nhóm chất liệu (Jaccard) + cosine embedding; nhớ theo cặp. */
function harmonyCache(): (a: ComboFeatures, b: ComboFeatures) => number {
  const cache = new Map<string, number>();
  const ids = new WeakMap<ComboFeatures, number>();
  let seq = 0;
  const idOf = (f: ComboFeatures) => {
    let id = ids.get(f);
    if (id === undefined) {
      id = seq++;
      ids.set(f, id);
    }
    return id;
  };
  return (a, b) => {
    const [x, y] = [idOf(a), idOf(b)].sort((m, n) => m - n);
    const key = `${x}:${y}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const attributes =
      (jaccard(a.colorFamilies, b.colorFamilies) +
        jaccard(a.materialFamilies, b.materialFamilies)) /
      2;
    const value =
      a.embedding && b.embedding
        ? 0.6 * attributes + 0.4 * Math.max(0, cosine(a.embedding, b.embedding))
        : attributes;
    cache.set(key, value);
    return value;
  };
}

function jaccard(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return NEUTRAL_HARMONY;
  const setB = new Set(b);
  const common = a.filter((v) => setB.has(v)).length;
  return common / new Set([...a, ...b]).size;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
