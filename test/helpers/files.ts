import type { UploadedFileData } from '../../src/common/upload/single-file-upload.js';

/** File upload giả (như multer memoryStorage). */
export function uploaded(
  buffer: Buffer,
  originalname: string,
  mimetype = 'application/octet-stream',
): UploadedFileData {
  return { buffer, size: buffer.length, originalname, mimetype };
}

/** Nội dung có magic bytes PNG, tổng `size` byte. */
export function pngBytes(size = 64): Buffer {
  const b = Buffer.alloc(Math.max(size, 8));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  return b;
}

/** Nội dung có magic bytes JPEG, tổng `size` byte. */
export function jpegBytes(size = 64): Buffer {
  const b = Buffer.alloc(Math.max(size, 3));
  Buffer.from([0xff, 0xd8, 0xff]).copy(b);
  return b;
}

/** glTF binary v2 hợp lệ (header khớp kích thước), tổng `size` byte (≥ 12). */
export function glbBytes(size = 64): Buffer {
  const b = Buffer.alloc(Math.max(size, 12));
  b.write('glTF', 0, 'ascii');
  b.writeUInt32LE(2, 4);
  b.writeUInt32LE(b.length, 8);
  return b;
}

/** PDF tối thiểu (`%PDF-`). */
export function pdfBytes(text = 'contract'): Buffer {
  return Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`);
}

export const pngFile = (size = 64, name = 'image.png') =>
  uploaded(pngBytes(size), name, 'image/png');
export const jpegFile = (size = 64, name = 'photo.jpg') =>
  uploaded(jpegBytes(size), name, 'image/jpeg');
export const glbFile = (size = 64, name = 'model.glb') =>
  uploaded(glbBytes(size), name, 'model/gltf-binary');
export const pdfFile = (name = 'contract.pdf') =>
  uploaded(pdfBytes(), name, 'application/pdf');
export const textFile = (name = 'note.txt') =>
  uploaded(Buffer.from('hello world, not a binary file'), name, 'text/plain');
