import { getDocument, GlobalWorkerOptions } from '../lib/pdf.min.mjs';

GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.mjs';

export const RENDER_SCALE = 1.5;

export function parseFormattedLine(line) {
  const parts = line.split(/(\*\*.*?\*\*)/g).filter(Boolean);
  return parts.map(part => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return { text: part.slice(2, -2), bold: true };
    }
    return { text: part, bold: false };
  });
}

function hexToPdfRgb(hex, rgbFn) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.substring(0, 2), 16) / 255;
  const g = parseInt(clean.substring(2, 4), 16) / 255;
  const b = parseInt(clean.substring(4, 6), 16) / 255;
  return rgbFn(r, g, b);
}

export async function loadPdfDocument(arrayBuffer) {
  return getDocument({ data: arrayBuffer.slice(0) }).promise;
}

export async function readPdfWorkflowTags(arrayBuffer) {
  try {
    const { PDFDocument } = window.PDFLib;
    const pdfDoc = await PDFDocument.load(arrayBuffer);
    const keywords = pdfDoc.getKeywords() || '';
    const tags = new Set(keywords.split(/[\s,]+/).filter(Boolean));
    return {
      reviewed: tags.has('reviewed') ? 'true' : undefined,
      assigned: tags.has('assigned') ? 'true' : undefined,
      approved: tags.has('approved') ? 'true' : undefined
    };
  } catch {
    return {};
  }
}

export async function renderPdfPage(pdfJsDoc, pageNum, canvas) {
  const page = await pdfJsDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: RENDER_SCALE });
  const ctx = canvas.getContext('2d');
  canvas.width = viewport.width;
  canvas.height = viewport.height;
  await page.render({ canvasContext: ctx, viewport }).promise;
}

export async function burnStampsToPdf(originalPdfBytes, stamps, canvasWidth, canvasHeight, workflowTag = '') {
  const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
  const pdfDoc = await PDFDocument.load(originalPdfBytes);
  const pages = pdfDoc.getPages();

  if (workflowTag) {
    const existing = pdfDoc.getKeywords() || '';
    const tags = new Set(existing.split(/[\s,]+/).filter(Boolean));
    tags.add(workflowTag);
    pdfDoc.setKeywords([...tags]);
  }

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  for (const stamp of stamps) {
    const page = pages[stamp.pageNum - 1];
    if (!page) continue;

    const { width: pdfW, height: pdfH } = page.getSize();
    const scaleX = pdfW / canvasWidth;
    const scaleY = pdfH / canvasHeight;

    const boxW = stamp.widthPx * scaleX;
    const boxH = stamp.heightPx * scaleY;
    const pdfX = stamp.leftPx * scaleX;
    const pdfY = pdfH - (stamp.topPx * scaleY) - boxH;

    const color = hexToPdfRgb(stamp.color, rgb);

    page.drawRectangle({
      x: pdfX,
      y: pdfY,
      width: boxW,
      height: boxH,
      borderColor: color,
      borderWidth: 1.8
    });

    const lines = (stamp.text || '').split('\n');
    const fontSize = 10.5;
    const lineHeight = 13;
    const totalTextBlockHeight = lines.length * lineHeight;
    let currentY = pdfY + (boxH + totalTextBlockHeight) / 2 - lineHeight + 3;

    for (const line of lines) {
      const segments = parseFormattedLine(line);

      let totalLineWidth = 0;
      for (const seg of segments) {
        const font = seg.bold ? fontBold : fontRegular;
        totalLineWidth += font.widthOfTextAtSize(seg.text, fontSize);
      }

      let cursorX = pdfX + (boxW - totalLineWidth) / 2;
      for (const seg of segments) {
        const font = seg.bold ? fontBold : fontRegular;
        page.drawText(seg.text, {
          x: cursorX,
          y: currentY,
          size: fontSize,
          font,
          color
        });
        cursorX += font.widthOfTextAtSize(seg.text, fontSize);
      }

      currentY -= lineHeight;
    }
  }

  return pdfDoc.save();
}