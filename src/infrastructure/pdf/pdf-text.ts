import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { PDFFont } from 'pdf-lib';

const require = createRequire(import.meta.url);
/** DejaVu Sans có đủ dấu tiếng Việt (font chuẩn của PDF chỉ có WinAnsi). */
const FONT_PATH = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const BOLD_FONT_PATH =
  require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

export interface FontFiles {
  regular: Buffer;
  bold: Buffer;
}

let fonts: Promise<FontFiles> | undefined;

/** Đọc font DejaVu một lần cho cả tiến trình (dùng chung các renderer pdf-lib). */
export function loadDejaVuFonts(): Promise<FontFiles> {
  fonts ??= Promise.all([readFile(FONT_PATH), readFile(BOLD_FONT_PATH)]).then(
    ([regular, bold]) => ({ regular, bold }),
  );
  return fonts;
}

/** Ngắt dòng theo từ; từ dài hơn một dòng (vd mã hash) thì cắt theo ký tự. */
export function wrapText(
  text: string,
  font: PDFFont,
  size: number,
  maxWidth: number,
): string[] {
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= maxWidth;
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const candidate = line ? `${line} ${word}` : word;
    if (fits(candidate)) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    let rest = word;
    while (!fits(rest)) {
      let cut = rest.length - 1;
      while (cut > 1 && !fits(rest.slice(0, cut))) cut--;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
  }
  if (line) lines.push(line);
  return lines;
}
