const fs = require('fs');
const { PDFDocument, PDFName, PDFArray, PDFDict } = require('pdf-lib');
const { toDevaNum } = require('./lyrics-structure');
const { sectionCountUnit } = require('./sections');
const { escapeHtml } = require('./template');
const { assignBhajanIds } = require('./pdf-template');
const { PDF_PAGE, PDF_RENDER_TIMEOUT_MS } = require('./pdf-page-spec');

const BADGE_WIDTH_MM = 28;
const BADGE_HEIGHT_MM = 5.2;
const HEADER_TOP_MM = 8.2;
const HEADER_HEIGHT_MM = 6.8;
const HEADER_PAD_X_MM = 2.5;
const CONTENT_PAD_X_MM = 9;

function mmToPt(mm) {
  return (mm / 25.4) * 72;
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

/** Render all unique Devanagari header counter badges in one fast Puppeteer PDF pass. */
async function renderHeaderBadgePdf(browser, uniqueLabels) {
  if (!uniqueLabels.length) return { pdfBytes: null, indexMap: new Map() };

  const pagesHtml = uniqueLabels
    .map(
      (label) =>
        `<div class="badge-page"><span class="badge-text">${escapeHtml(label)}</span></div>`,
    )
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="hi">
<head>
<meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
@page {
  size: ${BADGE_WIDTH_MM}mm ${BADGE_HEIGHT_MM}mm;
  margin: 0;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  font-family: 'Noto Sans Devanagari', 'Nirmala UI', 'Mangal', sans-serif;
}
.badge-page {
  width: ${BADGE_WIDTH_MM}mm;
  height: ${BADGE_HEIGHT_MM}mm;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  page-break-after: always;
  break-after: page;
}
.badge-page:last-child {
  page-break-after: auto;
  break-after: auto;
}
.badge-text {
  font-size: 8.6pt;
  font-weight: 600;
  line-height: 1.25;
  color: #5c4a42;
  white-space: nowrap;
}
</style>
</head>
<body>
${pagesHtml}
</body>
</html>`;

  const page = await browser.newPage();
  page.setDefaultTimeout(PDF_RENDER_TIMEOUT_MS);
  try {
    await page.setContent(html, { waitUntil: 'load', timeout: PDF_RENDER_TIMEOUT_MS });
    await page.evaluateHandle(() => document.fonts.ready);
    await page.emulateMediaType('print');
    const pdfBytes = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      omitBackground: true,
      displayHeaderFooter: false,
      timeout: PDF_RENDER_TIMEOUT_MS,
    });
    const indexMap = new Map(uniqueLabels.map((label, i) => [label, i]));
    return { pdfBytes, indexMap };
  } finally {
    await page.close();
  }
}

/** Stamp pre-rendered Devanagari header badges onto each content page of a section chunk. */
async function stampSectionHeaderBadges(chunkPdfPath, labelsByPage, badgePdfBytes, badgeIndexMap) {
  if (!badgePdfBytes || !labelsByPage.some(Boolean)) return;

  const doc = await PDFDocument.load(fs.readFileSync(chunkPdfPath));
  const badgeDoc = await PDFDocument.load(badgePdfBytes);
  const pages = doc.getPages();

  const x = mmToPt(
    PDF_PAGE.widthMm - PDF_PAGE.marginXMm - CONTENT_PAD_X_MM - HEADER_PAD_X_MM - BADGE_WIDTH_MM,
  );
  const y = mmToPt(
    PDF_PAGE.heightMm -
      PDF_PAGE.marginTopMm -
      HEADER_TOP_MM -
      HEADER_HEIGHT_MM / 2 -
      BADGE_HEIGHT_MM / 2,
  );

  const embeddedByLabel = new Map();
  for (let p = 0; p < pages.length; p += 1) {
    const label = labelsByPage[p];
    if (!label) continue;
    let embedded = embeddedByLabel.get(label);
    if (!embedded) {
      const idx = badgeIndexMap.get(label);
      if (idx == null) continue;
      embedded = await doc.embedPage(badgeDoc.getPage(idx));
      embeddedByLabel.set(label, embedded);
    }
    pages[p].drawPage(embedded, {
      x,
      y,
      width: mmToPt(BADGE_WIDTH_MM),
      height: mmToPt(BADGE_HEIGHT_MM),
    });
  }

  fs.writeFileSync(chunkPdfPath, await doc.save());
}

module.exports = {
  resolveSectionPageLabels,
  renderHeaderBadgePdf,
  stampSectionHeaderBadges,
};
