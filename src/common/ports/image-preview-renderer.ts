export const IMAGE_PREVIEW_RENDERER = Symbol('IMAGE_PREVIEW_RENDERER');

export interface ImagePreviewOptions {
  /** Cạnh dài tối đa (px); ảnh nhỏ hơn thì giữ kích thước. */
  maxEdge: number;
  /** Chữ watermark in chéo lặp lại trên ảnh, vd `PREVIEW · PRJ-0001`. */
  watermark: string;
}

/** Ảnh xem trước (thu nhỏ + watermark), dùng cho khách xem hồ sơ bàn giao khi chưa được tải bản gốc. */
export interface ImagePreviewRenderer {
  /** PNG / JPEG vào → JPEG ra. */
  renderWatermarkedPreview(
    image: Buffer,
    options: ImagePreviewOptions,
  ): Promise<Buffer>;
}
