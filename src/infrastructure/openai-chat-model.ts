import OpenAI from 'openai';
import type {
  ResponseCreateParamsStreaming,
  ResponseInputItem,
} from 'openai/resources/responses/responses';
import type {
  AiChatChunk,
  AiChatModel,
  AiChatTurnInput,
} from '../common/ports/ai-chat-model.js';

export interface OpenAiChatConfig {
  apiKey: string;
  model: string;
  /** Mức suy luận cho model GPT-5.x (`none | minimal | low | medium | high`); `null` = không gửi (model không suy luận). */
  reasoningEffort: string | null;
}

const REQUEST_TIMEOUT_MS = 60_000;

/**
 * Chat qua OpenAI Responses API (`stream: true`). Lượt gửi kết quả tool dùng `previous_response_id` (OpenAI lưu
 * lượt trước, gồm cả phần suy luận), nên chỉ cần gửi `function_call_output`.
 * `config = null` (chưa khai báo `OPENAI_API_KEY`) → `isConfigured() = false`.
 */
export class OpenAiChatModel implements AiChatModel {
  readonly provider = 'OPENAI';
  readonly modelName: string;
  private readonly client: OpenAI | null;

  constructor(private readonly config: OpenAiChatConfig | null) {
    this.modelName = config?.model ?? '';
    this.client = config
      ? new OpenAI({
          apiKey: config.apiKey,
          timeout: REQUEST_TIMEOUT_MS,
          maxRetries: 1,
        })
      : null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async *streamTurn(input: AiChatTurnInput): AsyncIterable<AiChatChunk> {
    if (!this.client || !this.config) {
      throw new Error('OpenAI chưa cấu hình (OPENAI_API_KEY)');
    }
    const params: ResponseCreateParamsStreaming = {
      model: this.config.model,
      instructions: input.instructions,
      input: input.input.map(toResponseInput),
      tools: input.tools.map((t) => ({
        type: 'function',
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        strict: false,
      })),
      previous_response_id: input.previousTurnId,
      max_output_tokens: input.maxOutputTokens,
      stream: true,
      ...(this.config.reasoningEffort
        ? {
            reasoning: {
              effort: this.config.reasoningEffort as 'low',
            },
          }
        : {}),
    };
    try {
      const stream = await this.client.responses.create(params, {
        signal: input.signal,
      });
      for await (const event of stream) {
        switch (event.type) {
          case 'response.output_text.delta':
            yield { type: 'text-delta', text: event.delta };
            break;
          case 'response.output_item.done':
            if (event.item.type === 'function_call') {
              yield {
                type: 'tool-call',
                callId: event.item.call_id,
                name: event.item.name,
                argumentsJson: event.item.arguments,
              };
            }
            break;
          case 'response.completed':
          case 'response.incomplete':
            yield {
              type: 'done',
              turnId: event.response.id,
              inputTokens: event.response.usage?.input_tokens ?? 0,
              outputTokens: event.response.usage?.output_tokens ?? 0,
              incomplete: event.type === 'response.incomplete',
            };
            return;
          case 'response.failed':
            throw new Error(
              `OpenAI response failed: ${event.response.error?.message ?? 'unknown error'}`,
            );
          case 'error':
            throw new Error(`OpenAI stream error: ${event.message}`);
          default:
            break;
        }
      }
      throw new Error('OpenAI stream kết thúc mà không có response.completed');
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

function toResponseInput(
  item: AiChatTurnInput['input'][number],
): ResponseInputItem {
  if (item.type === 'tool-result') {
    return {
      type: 'function_call_output',
      call_id: item.callId,
      output: item.output,
    };
  }
  return { type: 'message', role: item.role, content: item.content };
}
