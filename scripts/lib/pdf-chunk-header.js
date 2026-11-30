const fs = require('fs');
const path = require('path');
const { PDFDocument, PDFName, PDFArray, PDFDict } = require('pdf-lib');
const { ROOT } = require('./paths');
const { toDevaNum } = require('./lyrics-structure');
const { sectionCountUnit } = require('./sections');
const { escapeHtml } = require('./template');
const { createEmbeddedAssetResolver, normRel } = require('./pdf-assets');
const { assignBhajanIds } = require('./pdf-template');
const { PDF_PAGE, PDF_RENDER_TIMEOUT_MS } = require('./pdf-page-spec');

const HEADER_WIDTH_MM = PDF_PAGE.widthMm - PDF_PAGE.marginXMm * 2; // 174mm (matches frame width)
const HEADER_BAR_HEIGHT_MM = 6.8;
const HEADER_GAP_ABOVE_FRAME_MM = 4.0;
const HEADER_PAD_X_MM = 2.5;
const COUNTER_WIDTH_MM = 28;
const COUNTER_HEIGHT_MM = 5.2;

function mmToPt(mm) {
  return (mm / 25.4) * 72;
}

/** Tiny 48x48 JPEG data URI for the header icon so PDFs stay small (~1.5 KB vs 171 KB). */
async function buildTinyHeaderIconDataUri(siteIconRel) {
  const rel = normRel(siteIconRel || 'assets/icons/favicon.jpg');
  const abs = path.join(ROOT, rel);
  if (fs.existsSync(abs)) {
    try {
      const sharp = require('sharp');
      const buf = await sharp(abs)
        .rotate()
        .resize(48, 48, { fit: 'cover' })
        .jpeg({ quality: 82, mozjpeg: true })
        .toBuffer();
      return `data:image/jpeg;base64,${buf.toString('base64')}`;
    } catch {
      /* fallback to raw asset */
    }
  }
  const embedAsset = createEmbeddedAssetResolver();
  return embedAsset(rel).full;
}

/** Remove invisible #-end probe link annotations and their Catalog.Dests entries. */
function stripEndProbeLinks(doc, destsDict) {
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = annots.size() - 1; i >= 0; i -= 1) {
      const annot = doc.context.lookup(annots.get(i));
      if (!(annot instanceof PDFDict)) continue;
      const dest = annot.get(PDFName.of('Dest'));
      if (dest instanceof PDFName && dest.decodeText().endsWith('-end')) {
        annots.remove(i);
      }
    }
  }
  if (destsDict instanceof PDFDict) {
    for (const key of destsDict.keys()) {
      if (key.decodeText().endsWith('-end')) {
        destsDict.delete(key);
      }
    }
  }
}

/**
 * Inspect Chromium's PDF destinations in a section chunk to determine the label
 * for each page (first bhajan visible on that page, including continuations).
 */
async function resolveSectionPageLabels(chunkPdfPath, section, bhajans) {
  const orderedBhajans = assignBhajanIds(section, bhajans);
  if (!orderedBhajans.length) return [];
  const bytes = fs.readFileSync(chunkPdfPath);
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  const pageIdxByRef = new Map(pages.map((p, i) => [p.ref.toString(), i]));
  const dests = doc.catalog.lookup(PDFName.of('Dests'));

  const ranges = [];
  if (dests instanceof PDFDict) {
    orderedBhajans.forEach((b, i) => {
      if (!b.id) return;
      const startArr = dests.lookup(PDFName.of(b.id));
      const endArr = dests.lookup(PDFName.of(`${b.id}-end`));
      const startPage =
        startArr instanceof PDFArray ? pageIdxByRef.get(startArr.get(0)?.toString()) : undefined;
      const endPage =
        endArr instanceof PDFArray ? pageIdxByRef.get(endArr.get(0)?.toString()) : undefined;
      if (startPage != null) {
        ranges.push({
          num: i + 1,
          startPage,
          endPage: endPage != null ? endPage : startPage,
        });
      }
    });
  }

  stripEndProbeLinks(doc, dests);
  fs.writeFileSync(chunkPdfPath, await doc.save());

  const firstContentPage = section.banner ? 1 : 0;
  const totalDeva = toDevaNum(orderedBhajans.length);
  const fallbackLabel = `${totalDeva} ${sectionCountUnit(section)}`;

  const labelsByPage = [];
  for (let p = 0; p < pages.length; p += 1) {
    if (p < firstContentPage) {
      labelsByPage.push(null);
      continue;
    }
    const active = ranges.find((r) => r.startPage <= p && p <= r.endPage);
    if (active) {
      labelsByPage.push(`${toDevaNum(active.num)} / ${totalDeva}`);
    } else {
      labelsByPage.push(fallbackLabel);
    }
  }
  return labelsByPage;
}

async function printSmallHtmlPdf(browser, html, omitBackground) {
  const page = await browser.newPage();
  page.setDefaultTimeout(PDF_RENDER_TIMEOUT_MS);
  try {
    await page.setContent(html, { waitUntil: 'load', timeout: PDF_RENDER_TIMEOUT_MS });
    await page.evaluateHandle(() => document.fonts.ready);
    await page.emulateMediaType('print');
    return await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      omitBackground,
      displayHeaderFooter: false,
      timeout: PDF_RENDER_TIMEOUT_MS,
    });
  } finally {
    await page.close();
  }
}

/**
 * Render two lightweight PDFs:
 * 1) One bar per section (flat vector card + tiny icon + title — embedded once per section chunk)
 * 2) Unique counter badges ("१ / ७", etc. — pure vector text)
 */
async function renderSectionHeaderAssets(
  browser,
  sectionTitles,
  uniqueLabels,
  siteIconPath = 'assets/icons/favicon.jpg',
) {
  const iconDataUri = await buildTinyHeaderIconDataUri(siteIconPath);
  const iconHtml = iconDataUri
    ? `<img class="hdr__icon" src="${iconDataUri}" alt="">`
    : '';

  const barPagesHtml = sectionTitles
    .map(
      (title) =>
        `<div class="hdr">${iconHtml}<span class="hdr__title">${escapeHtml(title)}</span></div>`,
    )
    .join('\n');

  const barsHtml = `<!DOCTYPE html>
<html lang="hi">
<head>
<meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
@page { size: ${HEADER_WIDTH_MM}mm ${HEADER_BAR_HEIGHT_MM}mm; margin: 0; }
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: #faf6f0;
  font-family: 'Noto Sans Devanagari', 'Nirmala UI', 'Mangal', sans-serif;
}
.hdr {
  width: ${HEADER_WIDTH_MM}mm;
  height: ${HEADER_BAR_HEIGHT_MM}mm;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0 ${HEADER_PAD_X_MM}mm;
  background: #faf6f0;
  border: 1px solid #e0d0c4;
  page-break-after: always;
  break-after: page;
}
.hdr:last-child { page-break-after: auto; break-after: auto; }
.hdr__icon {
  display: block;
  width: 4.2mm;
  height: 4.2mm;
  border-radius: 0.6mm;
  object-fit: contain;
  flex: 0 0 auto;
}
.hdr__title {
  flex: 1;
  min-width: 0;
  font-size: 9.5pt;
  font-weight: 700;
  line-height: 1.25;
  color: #6b1f32;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
</head>
<body>${barPagesHtml}</body>
</html>`;

  const counterPagesHtml = uniqueLabels
    .map(
      (label) =>
        `<div class="badge-page"><span class="badge-text">${escapeHtml(label)}</span></div>`,
    )
    .join('\n');

  const countersHtml = `<!DOCTYPE html>
<html lang="hi">
<head>
<meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
@page { size: ${COUNTER_WIDTH_MM}mm ${COUNTER_HEIGHT_MM}mm; margin: 0; }
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  font-family: 'Noto Sans Devanagari', 'Nirmala UI', 'Mangal', sans-serif;
}
.badge-page {
  width: ${COUNTER_WIDTH_MM}mm;
  height: ${COUNTER_HEIGHT_MM}mm;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  page-break-after: always;
  break-after: page;
}
.badge-page:last-child { page-break-after: auto; break-after: auto; }
.badge-text {
  font-size: 8.6pt;
  font-weight: 600;
  line-height: 1.25;
  color: #5c4a42;
  white-space: nowrap;
}
</style>
</head>
<body>${counterPagesHtml}</body>
</html>`;

  const barsPdfBytes = sectionTitles.length ? await printSmallHtmlPdf(browser, barsHtml, false) : null;
  const countersPdfBytes = uniqueLabels.length
    ? await printSmallHtmlPdf(browser, countersHtml, true)
    : null;

  return {
    barsPdfBytes,
    barIndexByTitle: new Map(sectionTitles.map((t, i) => [t, i])),
    countersPdfBytes,
    counterIndexByLabel: new Map(uniqueLabels.map((l, i) => [l, i])),
  };
}

/** Stamp section header bar + Devanagari counter into the outer top margin of content pages. */
async function stampSectionHeaders(chunkPdfPath, sectionTitle, labelsByPage, headerAssets) {
  const { barsPdfBytes, barIndexByTitle, countersPdfBytes, counterIndexByLabel } = headerAssets;
  if (!barsPdfBytes || !countersPdfBytes || !labelsByPage.some(Boolean)) return;

  const barIdx = barIndexByTitle.get(sectionTitle);
  if (barIdx == null) return;

  const doc = await PDFDocument.load(fs.readFileSync(chunkPdfPath));
  const barsDoc = await PDFDocument.load(barsPdfBytes);
  const countersDoc = await PDFDocument.load(countersPdfBytes);
  const pages = doc.getPages();

  // Embed the section's icon+title bar ONCE for the entire chunk PDF.
  const embeddedBar = await doc.embedPage(barsDoc.getPage(barIdx));

  const barX = mmToPt(PDF_PAGE.marginXMm);
  const barY = mmToPt(PDF_PAGE.heightMm - PDF_PAGE.marginTopMm + HEADER_GAP_ABOVE_FRAME_MM);
  const counterX = mmToPt(
    PDF_PAGE.widthMm - PDF_PAGE.marginXMm - HEADER_PAD_X_MM - COUNTER_WIDTH_MM,
  );
  const counterY = mmToPt(
    PDF_PAGE.heightMm -
      PDF_PAGE.marginTopMm +
      HEADER_GAP_ABOVE_FRAME_MM +
      (HEADER_BAR_HEIGHT_MM - COUNTER_HEIGHT_MM) / 2,
  );

  const embeddedCounters = new Map();
  for (let p = 0; p < pages.length; p += 1) {
    const label = labelsByPage[p];
    if (!label) continue;
    let embeddedCounter = embeddedCounters.get(label);
    if (!embeddedCounter) {
      const idx = counterIndexByLabel.get(label);
      if (idx == null) continue;
      embeddedCounter = await doc.embedPage(countersDoc.getPage(idx));
      embeddedCounters.set(label, embeddedCounter);
    }
    pages[p].drawPage(embeddedBar, {
      x: barX,
      y: barY,
      width: mmToPt(HEADER_WIDTH_MM),
      height: mmToPt(HEADER_BAR_HEIGHT_MM),
    });
    pages[p].drawPage(embeddedCounter, {
      x: counterX,
      y: counterY,
      width: mmToPt(COUNTER_WIDTH_MM),
      height: mmToPt(COUNTER_HEIGHT_MM),
    });
  }

  fs.writeFileSync(chunkPdfPath, await doc.save());
}

module.exports = {
  resolveSectionPageLabels,
  renderSectionHeaderAssets,
  stampSectionHeaders,
};
