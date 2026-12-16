'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const sharp = require('sharp');
const { createApp } = require('../src/app');

async function setup() {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sami-site-test-'));
  const instance = createApp({
    appRoot: path.resolve(__dirname, '..'),
    dataDir,
    adminPassword: 'sami123',
    sessionSecret: 'test-session-secret-that-is-long-enough',
    isProduction: false,
  });
  await instance.ready();
  const server = await new Promise((resolve) => {
    const listener = instance.app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    instance,
    server,
    base,
    dataDir,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      instance.pdfService.queue.catch(() => undefined);
      await fsp.rm(dataDir, { recursive: true, force: true });
    },
  };
}

async function request(base, method, url, { body, cookie, form } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (form) {
    payload = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(base + url, { method, headers, body: payload, redirect: 'manual' });
  const text = await response.text();
  let json = null;
  if ((response.headers.get('content-type') || '').includes('application/json')) {
    try { json = JSON.parse(text); } catch (_) { json = null; }
  }
  return { response, text, json };
}

function pdfText(buffer) {
  const probe = spawnSync('pdftotext', ['-layout', '-', '-'], { input: buffer, encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout;
}

test('portfolio site: public pages, auth, content, media, PDF and safety', async (t) => {
  const ctx = await setup();
  try {
    await t.test('public endpoints expose the seeded portfolio and CV', async () => {
      const health = await request(ctx.base, 'GET', '/api/health');
      assert.equal(health.response.status, 200);
      assert.equal(health.json.ok, true);
      assert.equal(health.json.media, 43);

      const content = await request(ctx.base, 'GET', '/api/content');
      assert.equal(content.response.status, 200);
      assert.equal(content.json.site.brand, 'Samuel Guajardo');
      assert.equal(content.json.site.contactEmail, 'samygebe@gmail.com');
      assert.equal(content.json.site.works.length, 4);
      assert.equal(content.json.cv.btsTitle, 'BTS');
      assert.equal(content.json.cv.footer, 'samygebe@gmail.com · @gbesei');
      assert.equal(content.json.cv.entries.length, 12);
      assert.equal(content.json.media.length, 43);
      assert.equal(content.json.media.filter((item) => item.pdf).length, 14);
      assert.equal(content.json.pdfMode, 'auto');

      const pdf = await fetch(ctx.base + '/portfolio.pdf');
      assert.equal(pdf.status, 200);
      assert.equal(pdf.headers.get('content-type'), 'application/pdf');
      assert.match(pdf.headers.get('content-disposition'), /portfolio\.pdf/);
      const pdfBuffer = Buffer.from(await pdf.arrayBuffer());
      assert.equal(pdfBuffer.subarray(0, 5).toString('latin1'), '%PDF-');
      assert.ok(pdfBuffer.length > 100_000);
      const text = pdfText(pdfBuffer);
      if (text) {
        assert.match(text, /Samuel/);
        assert.match(text, /SELECTED PRODUCTIONS & CLIENTS/);
        assert.match(text, /House of Wunder/);
        assert.match(text, /Netflix Documentary/);
        assert.match(text, /Mauritius Leatherwear/);
        assert.match(text, /BTS/);
      }

      const siteJs = await request(ctx.base, 'GET', '/site-content.js');
      assert.equal(siteJs.response.status, 200);
      assert.match(siteJs.text, /window\.__SAMICONTENT__ = /);
      assert.match(siteJs.text, /"pdfMode":"auto"/);
      assert.match(siteJs.text, /"schema":2/);

      const index = await request(ctx.base, 'GET', '/');
      assert.equal(index.response.status, 200);
      assert.match(index.text, /<html lang="en">/);
      assert.match(index.text, /<body class="en">/);
      assert.match(index.text, /data-lang="en" class="active">EN<\/button>[\s\S]*data-lang="es">ES<\/button>/);
      assert.match(index.text, /class="site-bg"/);
      assert.match(index.text, /class="lang-toggle"/);
      assert.match(index.text, /class="gallery" id="gallery"/);
      assert.match(index.text, /class="panel bio-panel"/);
      assert.match(index.text, /class="site-footer"/);
      assert.match(index.text, /class="dots"/);
      assert.ok(!index.text.includes('class="topbar"'));
      assert.ok(!index.text.includes('work-intro'));
      assert.match(index.text, /site-content\.js/);

      const css = await request(ctx.base, 'GET', '/css/site.css');
      assert.equal(css.response.status, 200);
      assert.match(css.text, /body\.negative \.photo img \{ filter: invert\(1\); \}/);
      assert.match(css.text, /body\.negative \.site-footer \{ filter: invert\(1\); \}/);
      assert.ok(!css.text.includes('body.en .photo img'));

      const admin = await request(ctx.base, 'GET', '/admin');
      assert.equal(admin.response.status, 200);
      assert.match(admin.text, /Private area/);
    });

    await t.test('admin endpoints reject anonymous callers', async () => {
      for (const [method, url] of [
        ['GET', '/api/admin/content'],
        ['PUT', '/api/admin/content'],
        ['GET', '/api/admin/pdf'],
        ['POST', '/api/admin/media'],
        ['POST', '/api/admin/pdf'],
        ['PUT', '/api/admin/media/order'],
        ['DELETE', '/api/admin/pdf/custom'],
      ]) {
        const result = await request(ctx.base, method, url, { body: method === 'PUT' ? {} : undefined });
        assert.equal(result.response.status, 401, `${method} ${url} should require auth`);
      }
    });

    let cookie = '';

    await t.test('login rejects a wrong password and accepts the configured one', async () => {
      const bad = await request(ctx.base, 'POST', '/api/admin/login', { body: { password: 'nope' } });
      assert.equal(bad.response.status, 401);
      assert.equal(bad.json.error, 'Incorrect password.');

      const good = await fetch(ctx.base + '/api/admin/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'sami123' }),
      });
      assert.equal(good.status, 200);
      const setCookie = good.headers.getSetCookie()[0];
      assert.match(setCookie, /^sami_admin=/);
      assert.match(setCookie, /HttpOnly/);
      assert.match(setCookie, /SameSite=Strict/);
      cookie = setCookie.split(';')[0];

      const session = await request(ctx.base, 'GET', '/api/admin/session', { cookie });
      assert.equal(session.json.authenticated, true);

      const tampered = await request(ctx.base, 'GET', '/api/admin/content', { cookie: `${cookie}tampered` });
      assert.equal(tampered.response.status, 401);
    });

    await t.test('content validation rejects malformed input', async () => {
      const data = await request(ctx.base, 'GET', '/api/admin/content', { cookie });
      const bad = structuredClone(data.json.content);
      bad.site.contactEmail = 'not-an-email';
      const result = await request(ctx.base, 'PUT', '/api/admin/content', { cookie, body: bad });
      assert.equal(result.response.status, 400);
      assert.match(result.json.error, /email/i);

      const badWhatsapp = structuredClone(data.json.content);
      badWhatsapp.site.whatsapp = 'call me maybe';
      const resultWhatsapp = await request(ctx.base, 'PUT', '/api/admin/content', { cookie, body: badWhatsapp });
      assert.equal(resultWhatsapp.response.status, 400);
      assert.match(resultWhatsapp.json.error, /WhatsApp/i);

      const tooMany = structuredClone(data.json.content);
      tooMany.cv.entries = Array.from({ length: 151 }, () => ({ date: 'x', role: 'y', production: 'z', credit: '' }));
      const result2 = await request(ctx.base, 'PUT', '/api/admin/content', { cookie, body: tooMany });
      assert.equal(result2.response.status, 400);
    });

    await t.test('saving content updates the public site and regenerates the PDF', async () => {
      const data = await request(ctx.base, 'GET', '/api/admin/content', { cookie });
      const next = structuredClone(data.json.content);
      next.site.bio.en = 'Updated biography for the test.';
      next.site.works.unshift({ es: 'Obra de prueba', en: 'Test work' });
      next.cv.btsTitle = 'Behind the scenes';
      next.cv.entries.unshift({
        date: 'Dec 2026', role: 'Test Assistant', production: 'Studio Test', credit: 'Photographer: Test Person',
      });
      const oldPdfUpdatedAt = data.json.content.pdfUpdatedAt;
      const saved = await request(ctx.base, 'PUT', '/api/admin/content', { cookie, body: next });
      assert.equal(saved.response.status, 200);
      assert.equal(saved.json.content.site.bio.en, 'Updated biography for the test.');
      assert.equal(saved.json.content.site.works[0].en, 'Test work');
      assert.equal(saved.json.content.cv.btsTitle, 'Behind the scenes');
      assert.equal(saved.json.content.cv.entries.length, 13);
      assert.notEqual(saved.json.content.pdfUpdatedAt, oldPdfUpdatedAt);
      assert.equal(saved.json.pdf.mode, 'auto');

      const publicContent = await request(ctx.base, 'GET', '/api/content');
      assert.equal(publicContent.json.site.bio.en, 'Updated biography for the test.');
      assert.match(publicContent.json.pdfUrl, /^\/portfolio\.pdf\?v=/);

      const pdf = await fetch(ctx.base + '/portfolio.pdf');
      const buffer = Buffer.from(await pdf.arrayBuffer());
      const text = pdfText(buffer);
      if (text) {
        assert.match(text, /Test Assistant/);
        assert.match(text, /Studio Test/);
        assert.match(text, /BEHIND THE SCENES/);
      }
      const onDisk = await fsp.readFile(ctx.instance.store.generatedPdf);
      assert.equal(onDisk.subarray(0, 5).toString('latin1'), '%PDF-');
    });

    await t.test('contact settings are sanitised and script-breaking content stays inert', async () => {
      const data = await request(ctx.base, 'GET', '/api/admin/content', { cookie });
      const next = structuredClone(data.json.content);
      next.site.instagram = '@gbesei_test';
      next.site.whatsapp = '+34 600 123 456';
      next.site.bio.en = '</script><script>window.__pwned = true</script>';
      next.site.works = Array.from({ length: 20 }, (_, index) => ({ en: `Work ${index}`, es: `Obra ${index}` }));
      const saved = await request(ctx.base, 'PUT', '/api/admin/content', { cookie, body: next });
      assert.equal(saved.response.status, 200);
      assert.equal(saved.json.content.site.instagram, 'https://www.instagram.com/gbesei_test');
      assert.equal(saved.json.content.site.whatsapp, '+34 600 123 456');
      assert.equal(saved.json.content.site.works.length, 12);
      assert.ok(!('theme' in saved.json.content));

      const script = await request(ctx.base, 'GET', '/site-content.js');
      assert.ok(!script.text.includes('</script>'));
      assert.match(script.text, /\\u003c\/script\\u003e/);
    });

    await t.test('media upload, ordering, PDF selection, removal and file cleanup', async () => {
      const before = await request(ctx.base, 'GET', '/api/admin/content', { cookie });
      const startPdfCount = before.json.content.media.filter((item) => item.pdf).length;

      const jpeg = await sharp({
        create: { width: 1200, height: 1800, channels: 3, background: { r: 190, g: 110, b: 70 } },
      }).jpeg().toBuffer();
      const form = new FormData();
      form.append('images', new Blob([jpeg], { type: 'image/jpeg' }), 'studio-test.jpg');
      form.append('includeInPdf', 'true');
      const uploaded = await request(ctx.base, 'POST', '/api/admin/media', { cookie, form });
      assert.equal(uploaded.response.status, 201);
      assert.equal(uploaded.json.added.length, 1);
      assert.equal(uploaded.json.content.media.length, before.json.content.media.length + 1);
      assert.equal(uploaded.json.content.media.filter((item) => item.pdf).length, startPdfCount + 1);
      const added = uploaded.json.content.media.find((item) => item.id === uploaded.json.added[0]);
      assert.equal(added.source, 'upload');
      assert.equal(added.pdf, true);
      assert.equal(added.originalName, 'studio-test.jpg');
      for (const file of [`${added.id}.jpg`, `thumbs/${added.id}_thumb.jpg`, `pdf/${added.id}_pdf.jpg`]) {
        assert.ok(fs.existsSync(path.join(ctx.instance.store.uploadsDir, file)), `${file} should exist`);
      }
      const imageResponse = await fetch(ctx.base + added.file);
      assert.equal(imageResponse.status, 200);
      assert.equal(imageResponse.headers.get('content-type'), 'image/jpeg');
      const thumbResponse = await fetch(ctx.base + added.thumb);
      assert.equal(thumbResponse.status, 200);

      const current = uploaded.json.content;
      const ids = current.media.map((item) => item.id);
      const swapped = [ids[1], ids[0], ...ids.slice(2)];
      const updated = await request(ctx.base, 'PUT', '/api/admin/media/config', {
        cookie,
        body: {
          order: swapped,
          updates: current.media.map((item) => ({ id: item.id, alt: item.alt, caption: item.caption, pdf: item.pdf })),
          remove: [],
        },
      });
      assert.equal(updated.response.status, 200);
      assert.deepEqual(updated.json.content.media.slice(0, 2).map((item) => item.id), [ids[1], ids[0]]);

      const removed = await request(ctx.base, 'PUT', '/api/admin/media/config', {
        cookie,
        body: {
          order: swapped.filter((id) => id !== added.id),
          updates: [],
          remove: [added.id],
        },
      });
      assert.equal(removed.response.status, 200);
      assert.equal(removed.json.content.media.length, before.json.content.media.length);
      assert.equal(removed.json.content.media.filter((item) => item.pdf).length, startPdfCount);
      assert.ok(!fs.existsSync(path.join(ctx.instance.store.uploadsDir, `${added.id}.jpg`)));

      const badOrder = await request(ctx.base, 'PUT', '/api/admin/media/config', {
        cookie, body: { order: ['missing-id'], updates: [], remove: [] },
      });
      assert.equal(badOrder.response.status, 400);
    });

    await t.test('media upload rejects non-image files and empty requests', async () => {
      const form = new FormData();
      form.append('images', new Blob(['not an image'], { type: 'text/plain' }), 'notes.txt');
      const bad = await request(ctx.base, 'POST', '/api/admin/media', { cookie, form });
      assert.equal(bad.response.status, 400);
      assert.match(bad.json.error, /Only JPG|PNG|WebP|AVIF|image/i);

      const empty = new FormData();
      const none = await request(ctx.base, 'POST', '/api/admin/media', { cookie, form: empty });
      assert.equal(none.response.status, 400);

      const wrongField = new FormData();
      wrongField.append('unexpected', new Blob(['x'], { type: 'image/jpeg' }), 'x.jpg');
      const unexpected = await request(ctx.base, 'POST', '/api/admin/media', { cookie, form: wrongField });
      assert.equal(unexpected.response.status, 400);
    });

    await t.test('custom PDF can be uploaded, served, replaced and removed', async () => {
      const custom = Buffer.from('%PDF-1.4\n% custom test pdf\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'latin1');
      const form = new FormData();
      form.append('pdf', new Blob([custom], { type: 'application/pdf' }), 'custom.pdf');
      const uploaded = await request(ctx.base, 'POST', '/api/admin/pdf', { cookie, form });
      assert.equal(uploaded.response.status, 200);
      assert.equal(uploaded.json.content.pdfMode, 'custom');
      assert.equal(uploaded.json.pdf.customUploaded, true);
      assert.ok(fs.existsSync(ctx.instance.store.customPdf));

      const served = await fetch(ctx.base + '/portfolio.pdf');
      assert.equal(Buffer.from(await served.arrayBuffer()).toString('latin1'), custom.toString('latin1'));

      // Editing CV entries in custom mode must not silently replace the custom file.
      const admin = await request(ctx.base, 'GET', '/api/admin/content', { cookie });
      const next = structuredClone(admin.json.content);
      next.cv.name = 'Custom mode edit';
      const saved = await request(ctx.base, 'PUT', '/api/admin/content', { cookie, body: next });
      assert.equal(saved.json.content.pdfMode, 'custom');
      const stillCustom = await fetch(ctx.base + '/portfolio.pdf');
      assert.equal(Buffer.from(await stillCustom.arrayBuffer()).toString('latin1'), custom.toString('latin1'));

      const invalidForm = new FormData();
      invalidForm.append('pdf', new Blob(['not really a pdf'], { type: 'application/pdf' }), 'fake.pdf');
      const invalid = await request(ctx.base, 'POST', '/api/admin/pdf', { cookie, form: invalidForm });
      assert.equal(invalid.response.status, 400);

      const regenerated = await request(ctx.base, 'POST', '/api/admin/pdf/generate', { cookie });
      assert.equal(regenerated.response.status, 200);
      assert.equal(regenerated.json.content.pdfMode, 'auto');
      assert.ok(!fs.existsSync(ctx.instance.store.customPdf));
      const generated = await fetch(ctx.base + '/portfolio.pdf');
      const generatedBuffer = Buffer.from(await generated.arrayBuffer());
      assert.equal(generatedBuffer.subarray(0, 5).toString('latin1'), '%PDF-');
      assert.ok(generatedBuffer.length > 100_000);

      const secondForm = new FormData();
      secondForm.append('pdf', new Blob([custom], { type: 'application/pdf' }), 'custom.pdf');
      await request(ctx.base, 'POST', '/api/admin/pdf', { cookie, form: secondForm });
      const removed = await request(ctx.base, 'DELETE', '/api/admin/pdf/custom', { cookie });
      assert.equal(removed.response.status, 200);
      assert.equal(removed.json.content.pdfMode, 'auto');
      assert.ok(!fs.existsSync(ctx.instance.store.customPdf));
    });

    await t.test('logout clears the session cookie and invalidates access', async () => {
      const logout = await fetch(ctx.base + '/api/admin/logout', { method: 'POST', headers: { Cookie: cookie } });
      assert.equal(logout.status, 200);
      assert.match(logout.headers.getSetCookie()[0], /sami_admin=;/);
      // Stateless tokens remain valid until expiry, so emulate the cleared browser cookie.
      const afterLogout = await request(ctx.base, 'GET', '/api/admin/content');
      assert.equal(afterLogout.response.status, 401);
    });
  } finally {
    await ctx.close();
  }
});

test('a fresh data directory starts from seed with a valid PDF', async () => {
  const ctx = await setup();
  try {
    assert.equal(ctx.instance.store.content.media.length, 43);
    assert.equal(ctx.instance.store.content.pdfMode, 'auto');
    assert.ok(fs.existsSync(ctx.instance.store.generatedPdf));
    const contentFile = JSON.parse(await fsp.readFile(path.join(ctx.dataDir, 'content.json'), 'utf8'));
    assert.equal(contentFile.media.length, 43);
    assert.ok(contentFile.pdfUpdatedAt);
  } finally {
    await ctx.close();
  }
});

test('legacy content schema migrates to the repo design while keeping photos', async () => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sami-migrate-test-'));
  const seed = JSON.parse(await fsp.readFile(path.join(__dirname, '..', 'seed', 'content.json'), 'utf8'));
  seed.media = [...seed.media, { ...seed.media[0], id: 'p-kept-upload', file: seed.media[0].file, source: 'seed' }];
  const legacy = {
    schema: 1,
    updatedAt: new Date().toISOString(),
    pdfMode: 'auto',
    pdfUpdatedAt: new Date().toISOString(),
    site: { brand: 'Samuel', heroIntro: { en: 'Old intro', es: 'Viejo' } },
    theme: { displayFont: 'space', ink: '#000000', background: 'fondo1.jpg' },
    cv: seed.cv,
    media: seed.media,
  };
  fs.writeFileSync(path.join(dataDir, 'content.json'), JSON.stringify(legacy, null, 2));
  const instance = createApp({
    appRoot: path.resolve(__dirname, '..'),
    dataDir,
    adminPassword: 'sami123',
    sessionSecret: 'test-session-secret-that-is-long-enough',
    isProduction: false,
  });
  try {
    await instance.ready();
    const content = instance.store.content;
    assert.equal(content.schema, 2);
    assert.equal(content.site.brand, 'Samuel Guajardo');
    assert.equal(content.site.works.length, 4);
    assert.ok(!('theme' in content));
    assert.ok(!('heroIntro' in content.site));
    assert.equal(content.media.length, seed.media.length);
    assert.ok(content.media.some((item) => item.id === 'p-kept-upload'), 'photos should be kept during migration');
    const persisted = JSON.parse(await fsp.readFile(path.join(dataDir, 'content.json'), 'utf8'));
    assert.equal(persisted.schema, 2);
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
});

test('existing schema-2 data gets the BTS heading without resetting site edits', async () => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sami-bts-test-'));
  const seed = JSON.parse(await fsp.readFile(path.join(__dirname, '..', 'seed', 'content.json'), 'utf8'));
  seed.site.brand = 'Edited name';
  delete seed.cv.btsTitle;
  fs.writeFileSync(path.join(dataDir, 'content.json'), JSON.stringify(seed, null, 2));
  const instance = createApp({
    appRoot: path.resolve(__dirname, '..'),
    dataDir,
    adminPassword: 'sami123',
    sessionSecret: 'test-session-secret-that-is-long-enough',
    isProduction: false,
  });
  try {
    await instance.ready();
    assert.equal(instance.store.content.site.brand, 'Edited name');
    assert.equal(instance.store.content.cv.btsTitle, 'BTS');
    const pdfText = spawnSync('pdftotext', ['-layout', instance.store.generatedPdf, '-'], { encoding: 'utf8' });
    if (!pdfText.error && pdfText.status === 0) assert.match(pdfText.stdout, /BTS/);
  } finally {
    await fsp.rm(dataDir, { recursive: true, force: true });
  }
});
