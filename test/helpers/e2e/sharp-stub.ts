/**
 * Thay module `sharp` (addon native libvips) trong e2e. IMAGE_PREVIEW_RENDERER đã được thay bằng fake nên sharp không
 * bao giờ được gọi; nạp addon native lặp lại ở mỗi worker (mỗi file test dựng lại AppModule) làm tiến trình test trên
 * Windows thoát đột ngột giữa chừng.
 */
function sharp(): never {
  throw new Error('sharp không dùng trong e2e (IMAGE_PREVIEW_RENDERER là fake)');
}

export default sharp;
