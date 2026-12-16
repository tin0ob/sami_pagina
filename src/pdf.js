'use strict';

const fs = require('node:fs');
const path = require('node:path');
const PDFDocument = require('pdfkit');

const A4 = { width: 595.28, height: 841.89 };
const FONTS = {
  Display: 'pdf-playfair-700.ttf',
  Body: 'pdf-space-grotesk-400.ttf',
  BodyMedium: 'pdf-space-grotesk-500.ttf',
  BodySemi: 'pdf-space-grotesk-600.ttf',
  BodyBold: 'pdf-space-grotesk-700.ttf',
  Mono: 'pdf-courier-prime-400.ttf',
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function clean(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
}

function aspectOf(media) {
  const width = Number(media.width);
  const height = Number(media.height);
  if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
    return width / height;
  }
  return 2 / 3;
}

/**
 * Build a justified, auto-height image grid.
 *
 * A small dynamic program chooses the row breaks that keep every row close to
 * the target height, so the last row is not left with a single oversized
 * image. Rows always fill the available width.
 */
function buildGridRows(items, contentWidth, gap, targetHeight) {
  const n = items.length;
  if (!n) return [];

  const prefix = [0];
  for (const item of items) prefix.push(prefix[prefix.length - 1] + item.aspect);
  const heightFor = (from, to) => {
    const count = to - from;
    const sum = prefix[to] - prefix[from];
    return (contentWidth - gap * (count - 1)) / sum;
  };

  // Special case: a single image gets a generous, centred frame.
  if (n === 1) {
    const natural = heightFor(0, 1);
    const height = Math.min(natural, targetHeight * 2.6);
    return [{ items: [items[0]], height, centered: height < natural }];
  }

  const dp = new Array(n + 1).fill(Infinity);
  const previous = new Array(n + 1).fill(-1);
  dp[0] = 0;

  for (let end = 1; end <= n; end += 1) {
    for (let start = 0; start < end; start += 1) {
      if (dp[start] === Infinity) continue;
      const count = end - start;
      const height = heightFor(start, end);
      const ratio = height / targetHeight;
      // Keep rows visually consistent: not too squat, not too tall.
      if (count > 1 && (ratio < 0.55 || ratio > 1.75)) continue;
      const deviation = (height - targetHeight) / targetHeight;
      const cost = deviation * deviation * count + (count === 1 ? 0.4 : 0);
      if (dp[start] + cost < dp[end]) {
        dp[end] = dp[start] + cost;
        previous[end] = start;
      }
    }
  }

  const rows = [];
  if (dp[n] !== Infinity) {
    const breaks = [];
    let cursor = n;
    while (cursor > 0) {
      breaks.unshift([previous[cursor], cursor]);
      cursor = previous[cursor];
    }
    for (const [from, to] of breaks) {
      rows.push({ items: items.slice(from, to), height: heightFor(from, to), centered: false });
    }
    return rows;
  }

  // Fallback greedy layout (unusual image mixes).
  let current = [];
  for (const item of items) {
    current.push(item);
    const sum = current.reduce((total, entry) => total + entry.aspect, 0);
    const natural = (contentWidth - gap * (current.length - 1)) / sum;
    if (natural <= targetHeight) {
      rows.push({ items: current, height: natural, centered: false });
      current = [];
    }
  }
  if (current.length) {
    const sum = current.reduce((total, entry) => total + entry.aspect, 0);
    const natural = (contentWidth - gap * (current.length - 1)) / sum;
    const height = Math.min(natural, targetHeight * 1.6);
    rows.push({ items: current, height, centered: height < natural });
  }
  return rows;
}

function resolveImagePath(media, { publicDir, uploadsDir }) {
  const candidates = [];
  const pdfFile = clean(media.pdfFile);
  const file = clean(media.file);
  const pick = (url, dir) => {
    if (!url) return;
    if (url.startsWith('/pdf-images/')) candidates.push(path.join(publicDir, 'pdf-images', path.basename(url)));
    else if (url.startsWith('/images/')) candidates.push(path.join(publicDir, 'images', path.basename(url)));
    else if (url.startsWith('/uploads/pdf/')) candidates.push(path.join(uploadsDir, 'pdf', path.basename(url)));
    else if (url.startsWith('/uploads/')) candidates.push(path.join(uploadsDir, path.basename(url)));
    else if (dir) candidates.push(path.join(dir, path.basename(url)));
  };
  pick(pdfFile, uploadsDir);
  pick(file, publicDir);
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function drawFooter(doc, content, pageIndex, pageCount) {
  const footer = clean(content.cv && content.cv.footer);
  if (!footer) return;
  const bottom = A4.height - 24;
  doc.save();
  doc.font('Mono').fontSize(6.8).fillColor('#777166');
  doc.text(footer, 54, bottom, { width: A4.width - 108, align: 'left', lineBreak: false, characterSpacing: 0.25 });
  doc.text(`${String(pageIndex).padStart(2, '0')} / ${String(pageCount).padStart(2, '0')}`, 54, bottom, {
    width: A4.width - 108,
    align: 'right',
    lineBreak: false,
  });
  doc.restore();
}

/**
 * Draw the CV text pages. Returns the flow's final y position.
 */
function drawCvText(doc, content) {
  const cv = content.cv || {};
  const margin = 56;
  const contentWidth = A4.width - margin * 2;
  const bottomLimit = A4.height - margin - 24;
  let y = margin;

  const startContinuationPage = () => {
    doc.addPage();
    y = margin;
    const heading = clean(cv.sectionTitle) || 'SELECTED PRODUCTIONS & CLIENTS';
    doc.font('BodySemi').fontSize(7.8).fillColor('#55524b');
    doc.text(`${clean(cv.name)} — ${heading}`, margin, y, { width: contentWidth, characterSpacing: 1.25 });
    y += 20;
  };

  const name = clean(cv.name) || 'Samuel';
  const title = clean(cv.title) || 'photo assistant CV';
  const sectionTitle = clean(cv.sectionTitle) || 'SELECTED PRODUCTIONS & CLIENTS';

  // Name / title
  doc.font('Display').fontSize(31).fillColor('#11110f').text(name, margin, y, { width: contentWidth, characterSpacing: 0 });
  y = doc.y + 5;
  doc.font('BodyMedium').fontSize(9.4).fillColor('#3a3833');
  doc.text(title.toUpperCase(), margin, y, { width: contentWidth, characterSpacing: 1.5 });
  y = doc.y + 13;

  // Short accent rule
  doc.save();
  doc.moveTo(margin, y).lineTo(margin + 34, y).lineWidth(1.6).strokeColor('#11110f').stroke();
  doc.restore();
  y += 28;

  // Section heading
  doc.font('BodyBold').fontSize(8.4).fillColor('#11110f');
  doc.text(sectionTitle, margin, y, { width: contentWidth, characterSpacing: 1.35 });
  y = doc.y + 8;
  doc.save();
  doc.moveTo(margin, y).lineTo(margin + contentWidth, y).lineWidth(0.5).strokeColor('#c9c3b7').stroke();
  doc.restore();
  y += 17;

  const entries = Array.isArray(cv.entries) ? cv.entries : [];
  const indent = 13;
  const textWidth = contentWidth - indent;

  if (!entries.length) {
    doc.font('Body').fontSize(9.4).fillColor('#55524b');
    doc.text('Selected productions and clients will appear here.', margin, y, { width: contentWidth, characterSpacing: 0 });
    return doc.y;
  }

  for (const entry of entries) {
    const date = clean(entry.date);
    const role = clean(entry.role);
    const production = clean(entry.production);
    const credit = clean(entry.credit);
    const middle = [role, production].filter(Boolean).join(' – ');
    const line = [date, middle, credit].filter(Boolean).join('  |  ');
    if (!line) continue;

    doc.font('Body').fontSize(9.2).fillColor('#1f1e1b');
    const height = doc.heightOfString(line, { width: textWidth, lineGap: 3.1, characterSpacing: 0.05 });
    if (y + height > bottomLimit) {
      startContinuationPage();
      doc.font('Body').fontSize(9.2).fillColor('#1f1e1b');
    }

    // Small square bullet
    doc.save();
    doc.rect(margin + 1.5, y + 3.7, 2.6, 2.6).fillColor('#11110f').fill();
    doc.restore();

    doc.font('Body').fontSize(9.2).fillColor('#1f1e1b');
    doc.text(line, margin + indent, y, { width: textWidth, lineGap: 3.1, characterSpacing: 0.05 });
    y = doc.y + 8.6;
  }

  return y;
}

function drawImageGrid(doc, media, content, helpers) {
  const items = [];
  for (const item of media) {
    const imagePath = resolveImagePath(item, helpers);
    if (!imagePath) continue;
    items.push({ media: item, imagePath, aspect: aspectOf(item) });
  }

  const margin = 30;
  const top = 28;
  const bottomLimit = A4.height - 42;
  const gap = 8;
  const contentWidth = A4.width - margin * 2;

  doc.addPage();

  // The page 2 heading ("BTS" by default) uses the same style and size as the
  // PHOTO ASSISTANT CV subtitle on page 1.
  const pageTitle = clean(content.cv && content.cv.btsTitle);
  let gridTop = top;
  if (pageTitle) {
    const label = pageTitle.toUpperCase();
    doc.font('BodyMedium').fontSize(9.4).fillColor('#3a3833');
    const titleHeight = doc.heightOfString(label, { characterSpacing: 1.5 });
    doc.text(label, margin, top, { width: contentWidth, characterSpacing: 1.5, lineBreak: false });
    gridTop = top + titleHeight + 10;
  }

  if (!items.length) {
    doc.font('Body').fontSize(10).fillColor('#55524b');
    doc.text('No images selected for the CV grid yet.', margin, gridTop + 8, { width: contentWidth, characterSpacing: 0 });
    return;
  }

  const targetHeight = clamp((bottomLimit - gridTop) * 0.225, 138, 178);
  const rows = buildGridRows(items, contentWidth, gap, targetHeight);

  // If the whole grid can fit on this page with a small, even reduction in
  // row height, do that instead of pushing the last row onto a third page.
  // This keeps the default 14 photos on page 2 together with the new heading.
  const totalRows = rows.reduce((total, row) => total + row.height, 0);
  const totalGaps = gap * Math.max(0, rows.length - 1);
  const availableRows = bottomLimit - gridTop - totalGaps;
  const scale = totalRows > 0 ? Math.min(1, availableRows / totalRows) : 1;
  const fitToPage = scale < 1 && scale >= 0.75;
  const rowsToDraw = fitToPage
    ? rows.map((row) => ({ ...row, height: row.height * scale, centered: true }))
    : rows;

  let y = gridTop;
  for (const row of rowsToDraw) {
    if (y + row.height > bottomLimit) {
      doc.addPage();
      y = top;
    }
    const rowWidth = row.items.reduce((total, item) => total + item.aspect * row.height, 0) + gap * (row.items.length - 1);
    const startX = row.centered ? margin + Math.max(0, (contentWidth - rowWidth) / 2) : margin;
    let x = startX;
    for (const item of row.items) {
      const width = item.aspect * row.height;
      try {
        doc.save();
        doc.image(item.imagePath, x, y, { cover: [width, row.height], align: 'center', valign: 'center' });
        doc.restore();
      } catch (error) {
        doc.restore();
      }
      x += width + gap;
    }
    y += row.height + gap;
  }
}

/**
 * Generate the portfolio PDF. Returns a promise that resolves once the file is
 * fully written (atomically) at outputPath.
 */
function generatePortfolioPdf(content, outputPath, helpers) {
  const { publicDir, uploadsDir, fontsDir } = helpers;
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const tempPath = `${outputPath}.${process.pid}.${Date.now()}.tmp`;
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 56, bottom: 56, left: 56, right: 56 },
      autoFirstPage: true,
      bufferPages: true,
      info: {
        Title: `${clean(content.cv && content.cv.name) || 'Samuel'} — ${clean(content.cv && content.cv.title) || 'Photo assistant CV'}`,
        Author: clean(content.cv && content.cv.name) || 'Samuel',
        Creator: 'sami.c0ns.gripe',
      },
    });

    const stream = fs.createWriteStream(tempPath);
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      try { doc.end(); } catch (_) { /* noop */ }
      fs.rm(tempPath, { force: true }, () => reject(error));
    };

    stream.on('error', fail);
    doc.on('error', fail);
    stream.on('finish', () => {
      if (settled) return;
      settled = true;
      try {
        fs.renameSync(tempPath, outputPath);
        resolve(outputPath);
      } catch (error) {
        fs.rm(tempPath, { force: true }, () => reject(error));
      }
    });

    try {
      for (const [name, file] of Object.entries(FONTS)) {
        doc.registerFont(name, path.join(fontsDir, file));
      }
      doc.pipe(stream);

      drawCvText(doc, content);

      const selected = (Array.isArray(content.media) ? content.media : []).filter((item) => item && item.pdf);
      drawImageGrid(doc, selected, content, { publicDir, uploadsDir });

      // Page numbers on every page (including grid pages)
      const range = doc.bufferedPageRange();
      for (let index = range.start; index < range.start + range.count; index += 1) {
        doc.switchToPage(index);
        // Writing below the bottom margin would normally create a new page.
        const originalBottom = doc.page.margins.bottom;
        doc.page.margins.bottom = 0;
        drawFooter(doc, content, index - range.start + 1, range.count);
        doc.page.margins.bottom = originalBottom;
      }
      doc.end();
    } catch (error) {
      fail(error);
    }
  });
}

module.exports = {
  A4,
  buildGridRows,
  generatePortfolioPdf,
  resolveImagePath,
};
