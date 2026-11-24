export const AI_CHAT_MODEL = Symbol('AI_CHAT_MODEL');

/** Hàm (tool) model được gọi; `parameters` là JSON Schema của tham số. */
export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** Một phần tử đầu vào của lượt gọi: tin trong lịch sử, hoặc kết quả tool model vừa gọi ở lượt trước. */
export type AiChatInputItem =
  | { type: 'message'; role: 'user' | 'assistant'; content: string }
  | { type: 'tool-result'; callId: string; output: string };

export interface AiChatTurnInput {
  /** System prompt. */
  instructions: string;
  input: AiChatInputItem[];
  tools: AiToolDefinition[];
  /** Lượt trước của cùng câu trả lời (khi gửi kết quả tool); `null` = lượt đầu. */
  previousTurnId: string | null;
  maxOutputTokens: number;
  signal?: AbortSignal;
}

/** Phần nhỏ của câu trả lời, đến theo thứ tự. `done` luôn là phần cuối nếu không ném lỗi. */
export type AiChatChunk =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-call'; callId: string; name: string; argumentsJson: string }
  | {
      type: 'done';
      /** Id lượt (dùng làm `previousTurnId` khi gửi kết quả tool). */
      turnId: string;
      inputTokens: number;
      outputTokens: number;
      /** Bị cắt vì hết `maxOutputTokens`. */
      incomplete: boolean;
    };

/**
 * Model ngôn ngữ cho chat AI (OpenAI Responses API, stream). Một lời gọi = một lượt; vòng lặp tool do service lo.
 * Lỗi mạng / provider trả lỗi → ném `Error` thường; bị hủy qua `signal` → ném lỗi có `name = 'AbortError'`.
 */
export interface AiChatModel {
  /** Tên model (ghi `ai_generations.model_name`). */
  readonly provider: string;
  readonly modelName: string;
  /** Đã cấu hình API key. */
  isConfigured(): boolean;
  streamTurn(input: AiChatTurnInput): AsyncIterable<AiChatChunk>;
}
