import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../database/transaction-context.js';
import { PromptTemplate } from './entities/prompt-template.entity.js';

/** `prompt_templates` (seed sẵn; chưa có route Admin sửa). */
@Injectable()
export class PromptTemplatesRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(PromptTemplate);
  }

  findActiveByCode(code: string): Promise<PromptTemplate | null> {
    return this.repo.findOne({ where: { code, isActive: true } });
  }
}
