export const AI_IMAGE_EDITOR = Symbol('AI_IMAGE_EDITOR');

export interface AiImageEditInput {
  /** Ảnh nền (JPEG / PNG / WebP). */
  image: Buffer;
  mimeType: string;
  /** Mô tả thay đổi (đã dựng từ prompt template). */
  prompt: string;
  /** Định danh người dùng đã băm (theo dõi lạm dụng phía provider), không phải email / họ tên. */
  safetyIdentifier: string;
  signal?: AbortSignal;
}

export interface AiImageEditResult {
  image: Buffer;
  mimeType: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * Provider AI sửa ảnh theo mô tả (v23: khách gửi ảnh phòng trong chat AI → vẽ lại theo phong cách). Một lần gọi, không
 * stream. `isConfigured() = false` khi chưa khai báo khóa: service trả 503 `AI_PROVIDER_NOT_CONFIGURED`.
 */
export interface AiImageEditor {
  readonly provider: string;
  readonly modelName: string;
  /** Tham số gửi provider (ghi vào `ai_generations.model_params`). */
  readonly params: Readonly<Record<string, string>>;
  isConfigured(): boolean;
  edit(input: AiImageEditInput): Promise<AiImageEditResult>;
}
