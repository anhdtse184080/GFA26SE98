import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont, type PDFPage, rgb } from 'pdf-lib';
import { getDocumentProxy } from 'unpdf';
import {
  type ContractPdfRenderer,
  CUSTOMER_SIGNATURE_MARKER,
  type SignatureCertificateData,
} from '../../common/ports/contract-pdf-renderer.js';
import { loadDejaVuFonts, wrapText } from './pdf-text.js';

/** A4 (pt). */
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 56;
const LINE_GAP = 6;
const VN_TIME_ZONE = 'Asia/Ho_Chi_Minh';

/** Khung chữ ký (pt): vừa 3 dòng trống chừa sẵn trong hợp đồng mẫu. */
const STAMP_WIDTH = 190;
const STAMP_HEIGHT = 54;
const STAMP_PADDING = 6;
const STAMP_COLOR = rgb(0.05, 0.4, 0.25);
/** Khoảng cách từ mép dưới trang tới dòng xác nhận (dưới số trang của hợp đồng). */
const FOOTER_BOTTOM = 14;
const FOOTER_SIZE = 6.5;

/** Vị trí một dấu chỗ ký trên trang (tọa độ PDF, gốc dưới trái). */
interface SignatureSlot {
  pageIndex: number;
  centerX: number;
  /** Mép trên của dấu. */
  top: number;
}

/** Phần dùng của một đoạn chữ pdf.js trả về. */
interface TextItem {
  str: string;
  transform: number[];
  width: number;
}

export class PdfLibContractRenderer implements ContractPdfRenderer {
  async isReadablePdf(pdf: Buffer): Promise<boolean> {
    try {
      // Mặc định pdf-lib ném EncryptedPDFError với file mã hóa (không ghép trang chứng nhận được).
      const doc = await PDFDocument.load(pdf, { updateMetadata: false });
      return doc.getPageCount() > 0;
    } catch {
      return false;
    }
  }

  async countSignatureSlots(pdf: Buffer): Promise<number> {
    return (await this.findSignatureSlots(pdf)).length;
  }

  async renderSignedContract(
    pdf: Buffer,
    data: SignatureCertificateData,
  ): Promise<Buffer> {
    const slots = await this.findSignatureSlots(pdf);
    const doc = await PDFDocument.load(pdf, { updateMetadata: false });
    doc.registerFontkit(fontkit);
    const fonts = await loadDejaVuFonts();
    // `subset`: chỉ nhúng glyph dùng tới, file đã ký không phình thêm cả font.
    const regular = await doc.embedFont(fonts.regular, { subset: true });
    const bold = await doc.embedFont(fonts.bold, { subset: true });
    const signedAt = `${new Intl.DateTimeFormat('vi-VN', {
      timeZone: VN_TIME_ZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(data.signedAt)} (giờ Việt Nam)`;

    const pages = doc.getPages();
    for (const slot of slots) {
      this.drawStamp(pages[slot.pageIndex], slot, regular, bold, [
        data.signerName,
        signedAt,
        'Xác thực bằng OTP qua email',
      ]);
    }
    const footer = `Đã ký bởi ${data.signerName} · ${data.contractNo} · ${signedAt}`;
    for (const page of pages) this.drawFooter(page, footer, regular);
    this.addCertificatePage(doc, regular, bold, data, signedAt);

    return Buffer.from(await doc.save());
  }

  // ---------- Private ----------

  /**
   * Tìm dấu chỗ ký theo chữ trong PDF. Một dấu có thể bị trình xuất PDF tách thành nhiều đoạn, nên nối chữ cả trang
   * (bỏ khoảng trắng) rồi tìm. Trang bị xoay → bỏ qua (khung vẽ ra sẽ nằm nghiêng).
   */
  private async findSignatureSlots(pdf: Buffer): Promise<SignatureSlot[]> {
    // pdf.js chiếm vùng nhớ của mảng truyền vào: đưa bản sao, không đưa buffer gốc.
    const doc = await getDocumentProxy(new Uint8Array(pdf));
    try {
      const slots: SignatureSlot[] = [];
      for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
        const page = await doc.getPage(pageNumber);
        if (page.rotate !== 0) continue;
        const { items } = await page.getTextContent();
        const chars: { x: number; top: number }[] = [];
        let text = '';
        for (const item of items as TextItem[]) {
          if (typeof item.str !== 'string') continue;
          const [, , , scaleY, x, y] = item.transform;
          const step = item.str.length ? item.width / item.str.length : 0;
          for (let i = 0; i < item.str.length; i++) {
            if (!item.str[i].trim()) continue;
            text += item.str[i];
            chars.push({ x: x + step * (i + 0.5), top: y + scaleY });
          }
        }
        let at = text.indexOf(CUSTOMER_SIGNATURE_MARKER);
        while (at >= 0) {
          const first = chars[at];
          const last = chars[at + CUSTOMER_SIGNATURE_MARKER.length - 1];
          slots.push({
            pageIndex: pageNumber - 1,
            centerX: (first.x + last.x) / 2,
            top: first.top,
          });
          at = text.indexOf(
            CUSTOMER_SIGNATURE_MARKER,
            at + CUSTOMER_SIGNATURE_MARKER.length,
          );
        }
      }
      return slots;
    } finally {
      await doc.loadingTask.destroy();
    }
  }

  /** Khung nền trắng đè lên dấu chỗ ký; chữ tự thu nhỏ cho vừa khung. */
  private drawStamp(
    page: PDFPage,
    slot: SignatureSlot,
    regular: PDFFont,
    bold: PDFFont,
    [name, ...details]: string[],
  ): void {
    const box = page.getCropBox();
    const clamp = (value: number, min: number, max: number) =>
      Math.max(min, Math.min(value, max));
    const x = clamp(
      slot.centerX - STAMP_WIDTH / 2,
      box.x,
      box.x + box.width - STAMP_WIDTH,
    );
    const bottom = clamp(
      slot.top - STAMP_HEIGHT,
      box.y,
      box.y + box.height - STAMP_HEIGHT,
    );
    page.drawRectangle({
      x,
      y: bottom,
      width: STAMP_WIDTH,
      height: STAMP_HEIGHT,
      color: rgb(1, 1, 1),
      borderColor: STAMP_COLOR,
      borderWidth: 1,
    });

    let y = bottom + STAMP_HEIGHT - STAMP_PADDING;
    const line = (text: string, font: PDFFont, maxSize: number) => {
      const size = this.fitSize(
        text,
        font,
        maxSize,
        STAMP_WIDTH - STAMP_PADDING * 2,
      );
      y -= maxSize;
      page.drawText(text, {
        x: x + (STAMP_WIDTH - font.widthOfTextAtSize(text, size)) / 2,
        y,
        size,
        font,
        color: STAMP_COLOR,
      });
      y -= 3;
    };
    line('CHỨNG NHẬN KÝ', bold, 7.5);
    line(name, bold, 11);
    for (const detail of details) line(detail, regular, 7);
  }

  private drawFooter(page: PDFPage, text: string, font: PDFFont): void {
    // Trang xoay: chữ sẽ chạy dọc mép giấy; trang chứng nhận vẫn đủ thông tin.
    if (page.getRotation().angle % 360 !== 0) return;
    const box = page.getCropBox();
    const size = this.fitSize(text, font, FOOTER_SIZE, box.width - 40);
    page.drawText(text, {
      x: box.x + (box.width - font.widthOfTextAtSize(text, size)) / 2,
      y: box.y + FOOTER_BOTTOM,
      size,
      font,
      color: STAMP_COLOR,
    });
  }

  private fitSize(
    text: string,
    font: PDFFont,
    maxSize: number,
    maxWidth: number,
  ): number {
    return Math.min(
      maxSize,
      (maxSize * maxWidth) / font.widthOfTextAtSize(text, maxSize),
    );
  }

  private addCertificatePage(
    doc: PDFDocument,
    regular: PDFFont,
    bold: PDFFont,
    data: SignatureCertificateData,
    signedAt: string,
  ): void {
    const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    const maxWidth = PAGE_WIDTH - MARGIN * 2;
    let y = PAGE_HEIGHT - MARGIN;
    const write = (text: string, font: PDFFont, size: number) => {
      for (const line of wrapText(text, font, size, maxWidth)) {
        y -= size;
        page.drawText(line, {
          x: MARGIN,
          y,
          size,
          font,
          color: rgb(0.1, 0.1, 0.1),
        });
        y -= LINE_GAP;
      }
    };

    write('CHỨNG NHẬN KÝ', bold, 18);
    y -= 12;
    const rows: [string, string][] = [
      ['Số hợp đồng', data.contractNo],
      ['Mã dự án', data.projectCode],
      ['Người ký (khách hàng)', data.signerName],
      ['Email người ký', data.signerEmail],
      ['Thời điểm ký', signedAt],
    ];
    for (const [label, value] of rows) {
      write(label, bold, 11);
      write(value, regular, 11);
      y -= 4;
    }
    y -= 12;
    write(
      'Đại diện công ty đã ký và đóng dấu trên văn bản gốc (các trang trước) trước khi gửi khách hàng ký.',
      regular,
      10,
    );
    write(
      'Khách hàng đã xác nhận đọc và đồng ý với hợp đồng, nhập đúng họ tên và ký trong hệ thống bằng mã OTP ' +
        'gửi qua email đã đăng ký.',
      regular,
      10,
    );
  }
}
