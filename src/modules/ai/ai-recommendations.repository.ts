import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { TransactionContext } from '../../database/transaction-context.js';
import { AiRecommendation } from './entities/ai-recommendation.entity.js';

export type NewAiRecommendation = Pick<
  AiRecommendation,
  | 'projectId'
  | 'designVersionId'
  | 'generationId'
  | 'type'
  | 'designElementIds'
  | 'constraints'
  | 'candidates'
>;

/** `ai_recommendations`: gợi ý của AI cho Designer. Không xóa. */
@Injectable()
export class AiRecommendationsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(AiRecommendation);
  }

  create(recommendation: NewAiRecommendation): Promise<AiRecommendation> {
    return this.repo.save(
      this.repo.create({ ...recommendation, acceptedCandidateIndex: null }),
    );
  }

  findById(id: string): Promise<AiRecommendation | null> {
    return this.repo.findOne({ where: { id } });
  }

  findByIds(ids: readonly string[]): Promise<AiRecommendation[]> {
    if (!ids.length) return Promise.resolve([]);
    return this.repo.find({ where: { id: In([...ids]) } });
  }

  /** Gợi ý của một version, mới nhất trước. */
  async findPageByVersion(
    designVersionId: string,
    page: PageRequest,
  ): Promise<Paginated<AiRecommendation>> {
    const [items, total] = await this.repo.findAndCount({
      where: { designVersionId },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page.page - 1) * page.limit,
      take: page.limit,
    });
    return { items, page: page.page, limit: page.limit, total };
  }

  save(recommendation: AiRecommendation): Promise<AiRecommendation> {
    return this.repo.save(recommendation);
  }
}
