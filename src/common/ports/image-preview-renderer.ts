export const IMAGE_PREVIEW_RENDERER = Symbol('IMAGE_PREVIEW_RENDERER');

export interface ImagePreviewOptions {
  /** Cạnh dài tối đa (px); ảnh nhỏ hơn thì giữ kích thước. */
  maxEdge: number;
  /** Chữ watermark in chéo lặp lại trên ảnh, vd `PREVIEW · PRJ-0001`. */
  watermark: string;
}

/**
 * Xử lý ảnh: ảnh xem trước (thu nhỏ + watermark) cho khách xem hồ sơ bàn giao khi chưa được tải bản gốc; chuẩn hóa ảnh
 * khách gửi cho chat AI (v23).
 */
export interface ImagePreviewRenderer {
  /** PNG / JPEG vào → JPEG ra. */
  renderWatermarkedPreview(
    image: Buffer,
    options: ImagePreviewOptions,
  ): Promise<Buffer>;

  /**
   * PNG / JPEG / WebP vào → JPEG ra: xoay theo EXIF, thu nhỏ cạnh dài ≤ `maxEdge`, **bỏ toàn bộ metadata** (EXIF, vị trí
   * GPS). Ảnh hỏng → ném lỗi.
   */
  normalizeImage(image: Buffer, options: { maxEdge: number }): Promise<Buffer>;
}
