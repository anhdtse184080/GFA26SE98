import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, type PDFFont, type PDFPage, rgb } from 'pdf-lib';
import type {
  QuotationPdfData,
  QuotationPdfRenderer,
} from '../../common/ports/quotation-pdf-renderer.js';
import { loadDejaVuFonts, wrapText } from './pdf-text.js';

/** A4 ngang (pt): bảng BOM 7 cột. */
const PAGE_WIDTH = 841.89;
const PAGE_HEIGHT = 595.28;
const MARGIN = 36;
const FONT_SIZE = 9;
const LINE_HEIGHT = 12;
const CELL_PAD = 3;
const TEXT_COLOR = rgb(0.1, 0.1, 0.1);
const BORDER_COLOR = rgb(0.75, 0.75, 0.75);
const HEADER_FILL = rgb(0.93, 0.93, 0.93);

interface Column {
  title: string;
  width: number;
  align: 'left' | 'right';
}

const COLUMNS: Column[] = [
  { title: 'Nhóm', width: 80, align: 'left' },
  { title: 'Tên sản phẩm', width: 230, align: 'left' },
  { title: 'Nhà cung cấp', width: 150, align: 'left' },
  { title: 'ĐVT', width: 45, align: 'left' },
  { title: 'Số lượng', width: 60, align: 'right' },
  { title: 'Đơn giá', width: 100, align: 'right' },
  { title: 'Thành tiền', width: 104.89, align: 'right' },
];

/** Báo giá tổng + BOM dạng bảng, có ngắt trang. */
export class PdfLibQuotationRenderer implements QuotationPdfRenderer {
  async render(data: QuotationPdfData): Promise<Buffer> {
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    doc.setTitle(`Báo giá ${data.quotationNo}`);
    const files = await loadDejaVuFonts();
    const regular = await doc.embedFont(files.regular, { subset: true });
    const bold = await doc.embedFont(files.bold, { subset: true });

    let page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    let y = PAGE_HEIGHT - MARGIN;
    const newPage = () => {
      page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      y = PAGE_HEIGHT - MARGIN;
    };
    const ensure = (height: number) => {
      if (y - height < MARGIN) newPage();
    };
    const text = (s: string, font: PDFFont, size: number) => {
      for (const line of wrapText(s, font, size, PAGE_WIDTH - MARGIN * 2)) {
        ensure(size + 4);
        y -= size;
        page.drawText(line, { x: MARGIN, y, size, font, color: TEXT_COLOR });
        y -= 4;
      }
    };

    text(`BÁO GIÁ ${data.quotationNo}`, bold, 16);
    y -= 4;
    text(`Dự án: ${data.projectCode} – ${data.projectTitle}`, regular, 10);
    text(`Khách hàng: ${data.customerName}`, regular, 10);
    text(
      `Ngày lập: ${data.createdDate}` +
        (data.validUntil ? ` · Hiệu lực đến: ${data.validUntil}` : '') +
        ` · Trạng thái: ${data.status}`,
      regular,
      10,
    );
    y -= 8;

    const drawRow = (cells: string[], font: PDFFont, fill: boolean) => {
      const wrapped = cells.map((c, i) =>
        wrapText(c, font, FONT_SIZE, COLUMNS[i].width - CELL_PAD * 2),
      );
      const lines = Math.max(1, ...wrapped.map((w) => w.length));
      const height = lines * LINE_HEIGHT + CELL_PAD * 2;
      if (y - height < MARGIN) {
        newPage();
        if (!fill) drawHeader();
      }
      let x = MARGIN;
      wrapped.forEach((cellLines, i) => {
        const col = COLUMNS[i];
        drawCell(page, x, y, col.width, height, fill);
        cellLines.forEach((line, n) => {
          const w = font.widthOfTextAtSize(line, FONT_SIZE);
          const tx =
            col.align === 'right' ? x + col.width - CELL_PAD - w : x + CELL_PAD;
          page.drawText(line, {
            x: tx,
            y: y - CELL_PAD - (n + 1) * LINE_HEIGHT + 3,
            size: FONT_SIZE,
            font,
            color: TEXT_COLOR,
          });
        });
        x += col.width;
      });
      y -= height;
    };
    const drawHeader = () =>
      drawRow(
        COLUMNS.map((c) => c.title),
        bold,
        true,
      );

    drawHeader();
    for (const l of data.lines) {
      drawRow(
        [
          l.group,
          l.name,
          l.supplier,
          l.unit,
          l.quantity,
          l.unitPrice,
          l.lineTotal,
        ],
        regular,
        false,
      );
    }
    if (data.lines.length === 0) {
      drawRow(['', 'Không có sản phẩm', '', '', '', '', ''], regular, false);
    }

    y -= 12;
    text('Tổng theo nhóm', bold, 11);
    for (const b of data.breakdown)
      text(`${b.label}: ${b.amount}`, regular, 10);
    y -= 6;
    text(`Tiền sản phẩm: ${data.productsSubtotal}`, regular, 10);
    text(`Phí thiết kế: ${data.designFee}`, regular, 10);
    text(`TỔNG CỘNG: ${data.totalAmount}`, bold, 12);
    y -= 4;
    text(
      `${data.budget} → ${data.withinBudget ? 'Trong ngân sách' : 'Vượt ngân sách'}`,
      regular,
      10,
    );
    text(
      'Đơn giá là giá tại thời điểm chọn sản phẩm. Báo giá chỉ gồm phí thiết kế và sản phẩm, ' +
        'không gồm vận chuyển, lắp đặt, thi công.',
      regular,
      8,
    );

    return Buffer.from(await doc.save());
  }
}

function drawCell(
  page: PDFPage,
  x: number,
  top: number,
  width: number,
  height: number,
  fill: boolean,
): void {
  page.drawRectangle({
    x,
    y: top - height,
    width,
    height,
    borderColor: BORDER_COLOR,
    borderWidth: 0.5,
    ...(fill ? { color: HEADER_FILL } : {}),
  });
}
