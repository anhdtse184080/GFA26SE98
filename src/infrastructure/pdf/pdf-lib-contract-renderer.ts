import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont, rgb } from 'pdf-lib';
import type {
  ContractPdfRenderer,
  SignatureCertificateData,
} from '../../common/ports/contract-pdf-renderer.js';
import { loadDejaVuFonts, wrapText } from './pdf-text.js';

/** A4 (pt). */
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 56;
const LINE_GAP = 6;
const VN_TIME_ZONE = 'Asia/Ho_Chi_Minh';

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

  async appendSignaturePage(
    pdf: Buffer,
    data: SignatureCertificateData,
  ): Promise<Buffer> {
    const doc = await PDFDocument.load(pdf, { updateMetadata: false });
    doc.registerFontkit(fontkit);
    const fonts = await loadDejaVuFonts();
    // `subset`: chỉ nhúng glyph dùng tới, file đã ký không phình thêm cả font.
    const regular = await doc.embedFont(fonts.regular, { subset: true });
    const bold = await doc.embedFont(fonts.bold, { subset: true });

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

    write('CHỨNG NHẬN KÝ ĐIỆN TỬ', bold, 18);
    y -= 12;
    const signedAt = new Intl.DateTimeFormat('vi-VN', {
      timeZone: VN_TIME_ZONE,
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(data.signedAt);
    const rows: [string, string][] = [
      ['Số hợp đồng', data.contractNo],
      ['Mã dự án', data.projectCode],
      ['Người ký (khách hàng)', data.signerName],
      ['Email người ký', data.signerEmail],
      ['Thời điểm ký', `${signedAt} (giờ Việt Nam)`],
      ['Địa chỉ IP', data.ipAddress ?? 'Không xác định'],
      ['SHA-256 file chưa ký', data.documentHash],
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
      'Khách hàng ký điện tử trong hệ thống bằng mã OTP gửi qua email đã đăng ký. ' +
        'Mã SHA-256 ở trên xác nhận nội dung các trang trước không bị thay đổi so với file được gửi ký.',
      regular,
      10,
    );

    return Buffer.from(await doc.save());
  }
}
