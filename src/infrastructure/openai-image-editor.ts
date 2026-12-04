import OpenAI, { toFile } from 'openai';
import type { ImageEditParamsNonStreaming } from 'openai/resources/images';
import type {
  AiImageEditInput,
  AiImageEditor,
  AiImageEditResult,
} from '../common/ports/ai-image-editor.js';

export interface OpenAiImageConfig {
  apiKey: string;
  model: string;
  quality: 'low' | 'medium' | 'high';
  /** Chỉ gửi khi model hỗ trợ (vd `gpt-image-1.5`); `null` = không gửi (`gpt-image-2` không nhận tham số này). */
  inputFidelity: 'low' | 'high' | null;
}

/** Sinh ảnh mất 30–90 giây; chờ tối đa 3 phút. */
const REQUEST_TIMEOUT_MS = 180_000;
const OUTPUT_COMPRESSION = 85;

/**
 * Sửa ảnh qua OpenAI Images API (`images.edit`, model GPT Image): kích thước `auto` (giữ tỉ lệ gần ảnh gốc), xuất JPEG.
 * `config = null` (chưa khai báo `OPENAI_API_KEY`) → `isConfigured() = false`.
 */
export class OpenAiImageEditor implements AiImageEditor {
  readonly provider = 'OPENAI';
  readonly modelName: string;
  readonly params: Readonly<Record<string, string>>;
  private readonly client: OpenAI | null;

  constructor(private readonly config: OpenAiImageConfig | null) {
    this.modelName = config?.model ?? '';
    this.params = config
      ? {
          quality: config.quality,
          size: 'auto',
          outputFormat: 'jpeg',
          ...(config.inputFidelity
            ? { inputFidelity: config.inputFidelity }
            : {}),
        }
      : {};
    this.client = config
      ? new OpenAI({
          apiKey: config.apiKey,
          timeout: REQUEST_TIMEOUT_MS,
          maxRetries: 0,
        })
      : null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async edit(input: AiImageEditInput): Promise<AiImageEditResult> {
    if (!this.client || !this.config) {
      throw new Error('OpenAI chưa cấu hình (OPENAI_API_KEY)');
    }
    const ext = input.mimeType === 'image/png' ? 'png' : 'jpg';
    const params: ImageEditParamsNonStreaming = {
      model: this.config.model,
      image: await toFile(input.image, `room.${ext}`, {
        type: input.mimeType,
      }),
      prompt: input.prompt,
      n: 1,
      size: 'auto',
      quality: this.config.quality,
      output_format: 'jpeg',
      output_compression: OUTPUT_COMPRESSION,
      safety_identifier: input.safetyIdentifier,
      ...(this.config.inputFidelity
        ? { input_fidelity: this.config.inputFidelity }
        : {}),
    };
    try {
      const response = await this.client.images.edit(params, {
        signal: input.signal,
      });
      const b64 = response.data?.[0]?.b64_json;
      if (!b64) throw new Error('OpenAI không trả ảnh');
      return {
        image: Buffer.from(b64, 'base64'),
        mimeType: 'image/jpeg',
        inputTokens: response.usage?.input_tokens ?? 0,
        outputTokens: response.usage?.output_tokens ?? 0,
      };
    } catch (error) {
      if (input.signal?.aborted) {
        const abort = new Error('Request aborted');
        abort.name = 'AbortError';
        throw abort;
      }
      throw error;
    }
  }
}
