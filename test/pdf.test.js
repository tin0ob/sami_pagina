'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { buildGridRows, generatePortfolioPdf, resolveImagePath } = require('../src/pdf');

function media(index, ratio, selected = true) {
  return {
    id: `m-${index}`,
    file: `/pdf-images/fake-${index}.jpg`,
    pdfFile: `/pdf-images/fake-${index}.jpg`,
    width: ratio >= 1 ? Math.round(1000 * ratio) : 1000,
    height: ratio >= 1 ? 1000 : Math.round(1000 / ratio),
    pdf: selected,
  };
}

test('buildGridRows fills rows to the width and avoids orphan rows', () => {
  const items = Array.from({ length: 14 }, (_, index) => {
    const ratios = [0.676, 0.676, 0.676, 1.481, 1.481, 0.676, 1.481, 1.481, 0.676, 0.676, 0.676, 0.676, 0.676, 0.676];
    return { ...media(index, ratios[index]), aspect: ratios[index] };
  });
  const rows = buildGridRows(items, 535.28, 8, 174);
  assert.ok(rows.length >= 2);
  assert.equal(rows.reduce((total, row) => total + row.items.length, 0), items.length);
  for (const row of rows) {
    const width = row.items.reduce((total, item) => total + item.aspect * row.height, 0) + 8 * (row.items.length - 1);
    assert.ok(Math.abs(width - 535.28) < 0.01, 'row should be justified to the full width');
    assert.ok(row.height > 80 && row.height < 320);
  }
  assert.ok(rows[rows.length - 1].items.length >= 2, 'last row should not be a single orphan');
});

test('buildGridRows handles many images, a single image and empty input', () => {
  const many = Array.from({ length: 40 }, (_, index) => ({ aspect: index % 3 === 0 ? 1.5 : 0.667 }));
  const rows = buildGridRows(many, 535, 8, 174);
  assert.equal(rows.reduce((total, row) => total + row.items.length, 0), 40);
  assert.ok(rows.length >= 8);

  const single = buildGridRows([{ aspect: 0.667 }], 535, 8, 174);
  assert.equal(single.length, 1);
  assert.equal(single[0].centered, true);
  assert.ok(single[0].height <= 174 * 2.6 + 0.001);

  assert.deepEqual(buildGridRows([], 535, 8, 174), []);
});

test('resolveImagePath only resolves known media locations', () => {
  const root = path.resolve(__dirname, '..');
  const helpers = { publicDir: path.join(root, 'public'), uploadsDir: path.join(root, 'data', 'uploads') };
  assert.equal(
    resolveImagePath({ pdfFile: '/pdf-images/does-not-exist.jpg' }, helpers),
    null,
  );
  // Seeded images exist in public/pdf-images.
  const resolved = resolveImagePath({ pdfFile: '/pdf-images/r1-01801-0014.jpg' }, helpers);
  assert.equal(resolved, path.join(root, 'public', 'pdf-images', 'r1-01801-0014.jpg'));
  assert.equal(
    resolveImagePath({ pdfFile: '/pdf-images/../../etc/passwd' }, helpers),
    null,
  );
});

test('generatePortfolioPdf writes an atomically generated multi-page PDF', async () => {
  const root = path.resolve(__dirname, '..');
  const content = JSON.parse(await fsp.readFile(path.join(root, 'seed', 'content.json'), 'utf8'));
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'sami-pdf-test-'));
  try {
    const output = path.join(tmp, 'portfolio.pdf');
    await generatePortfolioPdf(content, output, {
      publicDir: path.join(root, 'public'),
      uploadsDir: path.join(tmp, 'uploads'),
      fontsDir: path.join(root, 'public', 'fonts'),
    });
    const stat = await fsp.stat(output);
    assert.ok(stat.size > 100_000);
    const buffer = await fsp.readFile(output);
    assert.equal(buffer.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.match(buffer.toString('latin1'), /%%EOF/);
    const leftovers = (await fsp.readdir(tmp)).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);

    // Fewer selected images still produce a valid PDF (one page).
    const smaller = structuredClone(content);
    smaller.media.forEach((item, index) => { item.pdf = index === 0; });
    const oneImagePdf = path.join(tmp, 'one-image.pdf');
    await generatePortfolioPdf(smaller, oneImagePdf, {
      publicDir: path.join(root, 'public'),
      uploadsDir: path.join(tmp, 'uploads'),
      fontsDir: path.join(root, 'public', 'fonts'),
    });
    const oneImageBuffer = await fsp.readFile(oneImagePdf);
    assert.equal(oneImageBuffer.subarray(0, 5).toString('latin1'), '%PDF-');

    // 40 selected images must spill onto extra pages rather than fail.
    const many = structuredClone(content);
    many.media = Array.from({ length: 40 }, (_, index) => content.media[index % content.media.length]);
    many.media.forEach((item) => { item.pdf = true; });
    const manyPdf = path.join(tmp, 'many-images.pdf');
    await generatePortfolioPdf(many, manyPdf, {
      publicDir: path.join(root, 'public'),
      uploadsDir: path.join(tmp, 'uploads'),
      fontsDir: path.join(root, 'public', 'fonts'),
    });
    const manyBuffer = await fsp.readFile(manyPdf);
    assert.ok(manyBuffer.length > 500_000);
    assert.equal(manyBuffer.subarray(0, 5).toString('latin1'), '%PDF-');
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});
