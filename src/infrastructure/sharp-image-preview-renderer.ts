import sharp from 'sharp';
import type {
  ImagePreviewOptions,
  ImagePreviewRenderer,
} from '../common/ports/image-preview-renderer.js';

const JPEG_QUALITY = 80;
const NORMALIZED_JPEG_QUALITY = 88;

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/**
 * Thu nhỏ bằng sharp, phủ lớp SVG chữ chéo lặp lại (trắng viền tối, bán trong suốt) rồi xuất JPEG; chuẩn hóa ảnh (xoay,
 * thu nhỏ, bỏ metadata).
 */
export class SharpImagePreviewRenderer implements ImagePreviewRenderer {
  async renderWatermarkedPreview(
    image: Buffer,
    options: ImagePreviewOptions,
  ): Promise<Buffer> {
    const resized = await sharp(image)
      .rotate() // theo EXIF orientation
      .resize({
        width: options.maxEdge,
        height: options.maxEdge,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: '#ffffff' }) // PNG trong suốt → nền trắng (JPEG không có alpha)
      .toBuffer({ resolveWithObject: true });
    const { width, height } = resized.info;
    const overlay = Buffer.from(
      this.watermarkSvg(width, height, options.watermark),
    );
    return sharp(resized.data)
      .composite([{ input: overlay, top: 0, left: 0 }])
      .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
      .toBuffer();
  }

  /** sharp mặc định không chép metadata sang ảnh ra (không gọi `withMetadata`). */
  normalizeImage(image: Buffer, options: { maxEdge: number }): Promise<Buffer> {
    return sharp(image)
      .rotate()
      .resize({
        width: options.maxEdge,
        height: options.maxEdge,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: NORMALIZED_JPEG_QUALITY, mozjpeg: true })
      .toBuffer();
  }

  /** Chữ xoay -30°, lặp theo lưới phủ kín ảnh; cỡ chữ theo cạnh ngắn. */
  private watermarkSvg(width: number, height: number, text: string): string {
    const fontSize = Math.max(14, Math.round(Math.min(width, height) / 14));
    const stepX = Math.max(fontSize * text.length * 0.7, fontSize * 8);
    const stepY = fontSize * 4;
    const diagonal = Math.ceil(Math.hypot(width, height));
    const label = escapeXml(text);
    const rows: string[] = [];
    let row = 0;
    for (let y = -diagonal; y < diagonal; y += stepY, row++) {
      const offset = row % 2 === 0 ? 0 : stepX / 2;
      for (let x = -diagonal + offset; x < diagonal; x += stepX) {
        rows.push(
          `<text x="${x.toFixed(0)}" y="${y.toFixed(0)}">${label}</text>`,
        );
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <g transform="translate(${width / 2} ${height / 2}) rotate(-30)"
     font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="${fontSize}" font-weight="bold"
     fill="#ffffff" fill-opacity="0.35" stroke="#000000" stroke-opacity="0.25" stroke-width="1">
    ${rows.join('\n    ')}
  </g>
</svg>`;
  }
}
