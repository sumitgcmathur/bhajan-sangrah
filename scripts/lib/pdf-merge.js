const fs = require('fs');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
/** Bottom-center page labels (chunk PDFs have no CSS footer). */
async function stampPageNumbers(pdfDoc) {
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const total = pdfDoc.getPageCount();
  const color = rgb(0.36, 0.29, 0.26);
  const size = 9;
  const bottomMm = 10;

  for (let i = 0; i < total; i++) {
    const page = pdfDoc.getPage(i);
    const { width } = page.getSize();
    const text = `${i + 1} / ${total}`;
    const textWidth = font.widthOfTextAtSize(text, size);
    page.drawText(text, {
      x: (width - textWidth) / 2,
      y: (bottomMm / 25.4) * 72,
      size,
      font,
      color,
    });
  }
}

async function mergePdfChunks(chunkSpecs, outPath) {
  const merged = await PDFDocument.create();
  const docCache = new Map();

  for (const spec of chunkSpecs) {
    const chunkPath = typeof spec === 'string' ? spec : spec.pdfPath;
    const requestedIndices = typeof spec === 'string' ? null : spec.pageIndices;
    if (!fs.existsSync(chunkPath)) {
      throw new Error(`Missing chunk PDF: ${chunkPath}`);
    }
    let doc = docCache.get(chunkPath);
    if (!doc) {
      doc = await PDFDocument.load(fs.readFileSync(chunkPath));
      docCache.set(chunkPath, doc);
    }
    const indices = requestedIndices || doc.getPageIndices();
    const pages = await merged.copyPages(doc, indices);
    for (const page of pages) {
      merged.addPage(page);
    }
  }

  await stampPageNumbers(merged);
  const pageCount = merged.getPageCount();
  fs.mkdirSync(require('path').dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, await merged.save());
  const mb = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(1);
  console.log(`Merged PDF: ${outPath} (${pageCount} pages, ${mb} MB)`);
}

module.exports = {
  mergePdfChunks,
  stampPageNumbers,
};
