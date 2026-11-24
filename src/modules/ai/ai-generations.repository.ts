import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../database/transaction-context.js';
import { AiGeneration } from './entities/ai-generation.entity.js';

export type NewAiGeneration = Pick<
  AiGeneration,
  | 'projectId'
  | 'designVersionId'
  | 'requestedBy'
  | 'promptTemplateId'
  | 'type'
  | 'input'
  | 'modelProvider'
  | 'modelName'
  | 'modelParams'
>;

/** `ai_generations`: mỗi lần gọi AI. Không xóa. */
@Injectable()
export class AiGenerationsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(AiGeneration);
  }

  /** Tạo ở trạng thái `PENDING`. */
  create(generation: NewAiGeneration): Promise<AiGeneration> {
    return this.repo.save(
      this.repo.create({ ...generation, status: 'PENDING' }),
    );
  }

  findById(id: string): Promise<AiGeneration | null> {
    return this.repo.findOne({ where: { id } });
  }

  save(generation: AiGeneration): Promise<AiGeneration> {
    return this.repo.save(generation);
  }
}
