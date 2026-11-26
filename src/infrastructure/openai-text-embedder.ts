import OpenAI from 'openai';
import {
  EMBEDDING_DIMENSIONS,
  type TextEmbedder,
} from '../common/ports/text-embedder.js';

export interface OpenAiEmbedderConfig {
  apiKey: string;
  model: string;
}

/** OpenAI cho tối đa 2048 input / request; giữ lô nhỏ để request không quá lớn. */
const BATCH_SIZE = 100;
const REQUEST_TIMEOUT_MS = 30_000;

/** Embedding qua OpenAI (`text-embedding-3-small`, `dimensions = EMBEDDING_DIMENSIONS` = 768). `config = null` → chưa cấu hình. */
export class OpenAiTextEmbedder implements TextEmbedder {
  readonly modelName: string;
  private readonly client: OpenAI | null;

  constructor(config: OpenAiEmbedderConfig | null) {
    this.modelName = config?.model ?? '';
    this.client = config
      ? new OpenAI({
          apiKey: config.apiKey,
          timeout: REQUEST_TIMEOUT_MS,
          maxRetries: 2,
        })
      : null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    if (!this.client) {
      throw new Error('OpenAI chưa cấu hình (OPENAI_API_KEY)');
    }
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE);
      const res = await this.client.embeddings.create({
        model: this.modelName,
        input: batch,
        dimensions: EMBEDDING_DIMENSIONS,
      });
      const sorted = [...res.data].sort((a, b) => a.index - b.index);
      for (const item of sorted) {
        if (item.embedding.length !== EMBEDDING_DIMENSIONS) {
          throw new Error(
            `Embedding có ${item.embedding.length} chiều, cần ${EMBEDDING_DIMENSIONS}`,
          );
        }
        vectors.push(item.embedding);
      }
    }
    return vectors;
  }
}
