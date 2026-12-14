'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');

const { Store, atomicWrite } = require('./store');
const { AdminAuth } = require('./auth');
const { generatePortfolioPdf } = require('./pdf');
const {
  ValidationError,
  singleLine,
  validateContentPayload,
} = require('./validate');

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PDF_BYTES = 30 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/avif', '.avif'],
]);
const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif']);
const UPLOAD_ID = /^u-[a-z0-9-]+$/;

function publicContent(content) {
  const url = `/portfolio.pdf?v=${encodeURIComponent(content.pdfUpdatedAt || content.updatedAt || '')}`;
  return {
    ...content,
    pdfUrl: url,
    pdfMode: content.pdfMode,
    pdfUpdatedAt: content.pdfUpdatedAt,
  };
}

function contentScript(content) {
  const payload = JSON.stringify(publicContent(content))
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `window.__SAMICONTENT__ = ${payload};\n`;
}

class PdfService {
  constructor(store, helpers) {
    this.store = store;
    this.helpers = helpers;
    this.queue = Promise.resolve();
  }

  generate() {
    const run = async () => {
      const snapshot = this.store.snapshot();
      await generatePortfolioPdf(snapshot, this.store.generatedPdf, this.helpers);
      if (this.store.content.pdfMode === 'auto') {
        await this.store.setPdfState('auto');
      }
      return this.store.generatedPdf;
    };
    const job = this.queue.then(run, run);
    this.queue = job.then(() => undefined, () => undefined);
    return job;
  }
}

function uploadError(message) {
  const error = new ValidationError(message);
  return error;
}

function createApp(options = {}) {
  const app = express();
  const appRoot = options.appRoot || path.resolve(__dirname, '..');
  const publicDir = path.join(appRoot, 'public');
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(appRoot, 'data');
  const seedFile = options.seedFile || path.join(appRoot, 'seed', 'content.json');
  const fontsDir = path.join(publicDir, 'fonts');
  const isProduction = options.isProduction != null ? options.isProduction : process.env.NODE_ENV === 'production';

  const store = new Store({ dataDir, seedFile, appRoot });
  const pdfService = new PdfService(store, { publicDir, uploadsDir: store.uploadsDir, fontsDir });
  let auth;
  let readyPromise = null;

  async function init() {
    await store.init();
    if (store.content.pdfMode === 'custom' && !fs.existsSync(store.customPdf)) {
      await store.setPdfState('auto');
    }
    // Always keep a fresh generated CV on disk. When a custom PDF is active,
    // it is served instead, but this fallback stays ready.
    await pdfService.generate();
    auth = new AdminAuth({
      password: options.adminPassword || process.env.ADMIN_PASSWORD || 'sami123',
      secret: options.sessionSecret || store.ensureSessionSecret(),
      isProduction,
    });
  }

  function ready() {
    if (!readyPromise) readyPromise = init();
    return readyPromise;
  }

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Conservative headers. Caddy adds HSTS at the edge.
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
    );
    next();
  });

  app.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/admin' || req.path.startsWith('/admin/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  const memoryUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_IMAGE_BYTES, files: 8, fields: 8 },
    fileFilter: (req, file, cb) => {
      const extension = path.extname(file.originalname || '').toLowerCase();
      if (!ALLOWED_IMAGE_TYPES.has(file.mimetype) || !ALLOWED_IMAGE_EXTENSIONS.has(extension)) {
        cb(uploadError('Only JPG, PNG, WebP and AVIF images can be uploaded.'));
        return;
      }
      cb(null, true);
    },
  });
  const imageUpload = memoryUpload.array('images', 8);
  const pdfUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_PDF_BYTES, files: 1, fields: 2 },
    fileFilter: (req, file, cb) => {
      const isPdf = file.mimetype === 'application/pdf' || path.extname(file.originalname || '').toLowerCase() === '.pdf';
      if (!isPdf) {
        cb(uploadError('Only a PDF file can be uploaded.'));
        return;
      }
      cb(null, true);
    },
  }).single('pdf');

  // ---------------------------------------------------------------------
  // Public API and pages
  // ---------------------------------------------------------------------

  app.get('/api/health', (req, res) => {
    const content = store.content;
    res.json({
      ok: true,
      updatedAt: content ? content.updatedAt : null,
      pdfMode: content ? content.pdfMode : null,
      media: content && Array.isArray(content.media) ? content.media.length : 0,
    });
  });

  app.get('/api/content', (req, res) => {
    res.json(publicContent(store.snapshot()));
  });

  app.get('/site-content.js', (req, res) => {
    res.type('application/javascript').send(contentScript(store.snapshot()));
  });

  app.get('/portfolio.pdf', async (req, res, next) => {
    try {
      let filePath = store.getPdfPath();
      if (!fs.existsSync(filePath)) {
        await pdfService.generate();
        filePath = store.getPdfPath();
      }
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline; filename="portfolio.pdf"');
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(filePath, { dotfiles: 'allow' });
    } catch (error) {
      next(error);
    }
  });

  app.get('/', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(publicDir, 'index.html'), { dotfiles: 'allow' });
  });

  app.get(['/admin', '/admin/'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(publicDir, 'admin', 'index.html'), { dotfiles: 'allow' });
  });

  // ---------------------------------------------------------------------
  // Admin authentication
  // ---------------------------------------------------------------------

  app.get('/api/admin/session', (req, res) => {
    res.json({ authenticated: Boolean(auth && auth.isAuthenticated(req)) });
  });

  app.post('/api/admin/login', (req, res) => {
    if (!auth) return res.status(503).json({ error: 'Server is starting, try again.' });
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    if (auth.isBlocked(ip)) {
      return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
    }
    const password = req.body && typeof req.body.password === 'string' ? req.body.password : '';
    if (!auth.checkPassword(password)) {
      auth.noteFailure(ip);
      return res.status(401).json({ error: 'Incorrect password.' });
    }
    auth.clearFailures(ip);
    auth.setCookie(req, res, auth.createToken());
    return res.json({ authenticated: true });
  });

  app.post('/api/admin/logout', (req, res) => {
    if (auth) auth.clearCookie(req, res);
    res.json({ authenticated: false });
  });

  const requireAdmin = (req, res, next) => {
    if (auth && auth.isAuthenticated(req)) return next();
    return res.status(401).json({ error: 'Authentication required.' });
  };

  // ---------------------------------------------------------------------
  // Admin content
  // ---------------------------------------------------------------------

  function adminPayload() {
    const content = store.snapshot();
    return {
      content,
      pdf: {
        mode: content.pdfMode,
        updatedAt: content.pdfUpdatedAt,
        customUploaded: content.pdfMode === 'custom' && fs.existsSync(store.customPdf),
        url: publicContent(content).pdfUrl,
      },
    };
  }

  async function regenerateIfAuto() {
    if (store.content.pdfMode === 'auto') await pdfService.generate();
  }

  app.get('/api/admin/content', requireAdmin, (req, res) => {
    res.json(adminPayload());
  });

  app.put('/api/admin/content', requireAdmin, async (req, res, next) => {
    try {
      const validated = validateContentPayload(req.body);
      await store.update((draft) => {
        draft.site = validated.site;
        draft.cv = validated.cv;
      });
      if (store.content.pdfMode === 'auto') {
        try {
          await pdfService.generate();
        } catch (error) {
          return res.status(500).json({ error: `Content was saved, but the PDF could not be generated: ${error.message}`, ...adminPayload() });
        }
      }
      return res.json(adminPayload());
    } catch (error) {
      return next(error);
    }
  });

  // ---------------------------------------------------------------------
  // Admin media
  // ---------------------------------------------------------------------

  function decodeOriginalName(name) {
    let value = String(name || 'image');
    try {
      const decoded = Buffer.from(value, 'latin1').toString('utf8');
      if (!decoded.includes('\uFFFD')) value = decoded;
    } catch (_) {
      // keep the original value
    }
    return value.slice(0, 200);
  }

  async function processImage(buffer, id, allowedMime) {
    const base = sharp(buffer, { failOn: 'error', animated: false }).rotate();
    const metadata = await base.metadata();
    if (!metadata || !metadata.format) throw new Error('Unrecognised image format.');
    if (metadata.width && metadata.height && metadata.width * metadata.height > 80_000_000) {
      throw new Error('Image is too large to process.');
    }
    const fullName = `${id}.jpg`;
    const thumbName = `${id}_thumb.jpg`;
    const pdfName = `${id}_pdf.jpg`;
    const fullPath = path.join(store.uploadsDir, fullName);
    const thumbPath = path.join(store.uploadsDir, 'thumbs', thumbName);
    const pdfPath = path.join(store.uploadsDir, 'pdf', pdfName);

    const fullInfo = await base.clone()
      .resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#f2eee5' })
      .jpeg({ quality: 86, mozjpeg: true, progressive: true })
      .toFile(fullPath);
    await base.clone()
      .resize({ width: 760, height: 760, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#f2eee5' })
      .jpeg({ quality: 80, mozjpeg: true, progressive: true })
      .toFile(thumbPath);
    await base.clone()
      .resize({ width: 1500, height: 1500, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#f2eee5' })
      .jpeg({ quality: 82, mozjpeg: true, progressive: true })
      .toFile(pdfPath);

    return {
      media: {
        id,
        file: `/uploads/${fullName}`,
        thumb: `/uploads/thumbs/${thumbName}`,
        pdfFile: `/uploads/pdf/${pdfName}`,
        width: fullInfo.width,
        height: fullInfo.height,
        originalName: '',
        alt: '',
        caption: '',
        pdf: false,
        source: 'upload',
      },
      paths: [fullPath, thumbPath, pdfPath],
    };
  }

  app.post('/api/admin/media', requireAdmin, (req, res, next) => {
    imageUpload(req, res, async (uploadFailure) => {
      if (uploadFailure) return next(uploadFailure);
      try {
        const files = Array.isArray(req.files) ? req.files : [];
        if (!files.length) throw new ValidationError('Choose at least one image to upload.');
        const includeInPdf = req.body && ['true', '1', 'on'].includes(String(req.body.includeInPdf).toLowerCase());
        const created = [];
        const errors = [];
        const createdPaths = [];

        for (const file of files) {
          const id = `u-${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}`;
          try {
            const processed = await processImage(file.buffer, id, file.mimetype);
            const originalName = decodeOriginalName(file.originalname);
            processed.media.originalName = originalName;
            processed.media.alt = '';
            processed.media.pdf = includeInPdf;
            created.push(processed.media);
            createdPaths.push(...processed.paths);
          } catch (error) {
            errors.push(`${decodeOriginalName(file.originalname)}: ${error.message}`);
          }
        }

        if (!created.length) {
          throw new ValidationError(`Could not process the uploaded image${files.length > 1 ? 's' : ''}. ${errors.join(' ')}`.trim());
        }

        await store.update((draft) => {
          draft.media.push(...created);
        });
        if (includeInPdf) await regenerateIfAuto();

        return res.status(201).json({
          ...adminPayload(),
          added: created.map((item) => item.id),
          errors,
        });
      } catch (error) {
        return next(error);
      }
    });
  });

  function findMedia(content, id) {
    return content.media.find((item) => item.id === id);
  }

  // One atomic save for the whole photo workspace: removals, ordering and
  // per-photo captions/alt text/CV-grid selection.
  app.put('/api/admin/media/config', requireAdmin, async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const remove = Array.isArray(body.remove) ? [...new Set(body.remove.map(String))] : [];
      const updatesInput = Array.isArray(body.updates) ? body.updates : [];
      if (remove.length > 300 || updatesInput.length > 300) throw new ValidationError('Too many image changes in one request.');

      let removedItems = [];
      let pdfChanged = false;
      await store.update((draft) => {
        const byId = new Map(draft.media.map((item) => [item.id, item]));
        for (const id of remove) {
          if (!byId.has(id)) throw new ValidationError('One of the images to remove no longer exists. Reload the page and try again.');
        }
        const removedSet = new Set(remove);
        removedItems = draft.media.filter((item) => removedSet.has(item.id));
        const beforePdfOrder = draft.media.filter((item) => item.pdf).map((item) => item.id).join('|');

        draft.media = draft.media.filter((item) => !removedSet.has(item.id));
        const remaining = draft.media.map((item) => item.id);

        if (body.order !== undefined) {
          if (!Array.isArray(body.order)) throw new ValidationError('Expected an ids array for the image order.');
          const order = body.order.map(String);
          if (order.length !== remaining.length || new Set(order).size !== order.length || order.some((id) => !byId.has(id) || removedSet.has(id))) {
            throw new ValidationError('The image order must include every remaining image exactly once.');
          }
          draft.media = order.map((id) => byId.get(id));
        }

        for (const update of updatesInput) {
          if (!update || typeof update !== 'object') continue;
          const media = byId.get(String(update.id || ''));
          if (!media || removedSet.has(media.id)) continue;
          if (typeof update.alt === 'string') media.alt = singleLine(update.alt, 240);
          if (typeof update.caption === 'string') media.caption = singleLine(update.caption, 240);
          if (typeof update.pdf === 'boolean') media.pdf = update.pdf;
        }

        const afterPdfOrder = draft.media.filter((item) => item.pdf).map((item) => item.id).join('|');
        pdfChanged = beforePdfOrder !== afterPdfOrder;
      });

      await Promise.all(removedItems
        .filter((item) => item.source === 'upload' && UPLOAD_ID.test(item.id))
        .flatMap((item) => [
          path.join(store.uploadsDir, `${item.id}.jpg`),
          path.join(store.uploadsDir, 'thumbs', `${item.id}_thumb.jpg`),
          path.join(store.uploadsDir, 'pdf', `${item.id}_pdf.jpg`),
        ])
        .map((file) => fsp.rm(file, { force: true }).catch(() => undefined)));

      if (pdfChanged) await regenerateIfAuto();
      return res.json(adminPayload());
    } catch (error) {
      return next(error);
    }
  });

  app.patch('/api/admin/media', requireAdmin, async (req, res, next) => {
    try {
      const updates = Array.isArray(req.body && req.body.updates) ? req.body.updates : null;
      if (!updates) throw new ValidationError('Expected an updates array.');
      if (updates.length > 300) throw new ValidationError('Too many updates in one request.');
      let changed = 0;
      await store.update((draft) => {
        for (const update of updates) {
          if (!update || typeof update !== 'object') continue;
          const media = findMedia(draft, String(update.id || ''));
          if (!media) continue;
          if (typeof update.alt === 'string') media.alt = singleLine(update.alt, 240);
          if (typeof update.caption === 'string') media.caption = singleLine(update.caption, 240);
          if (typeof update.pdf === 'boolean') media.pdf = update.pdf;
          changed += 1;
        }
      });
      if (!changed) throw new ValidationError('No matching images were found.');
      return res.json(adminPayload());
    } catch (error) {
      return next(error);
    }
  });

  app.patch('/api/admin/media/:id', requireAdmin, async (req, res, next) => {
    try {
      const id = String(req.params.id || '');
      let pdfChanged = false;
      await store.update((draft) => {
        const media = findMedia(draft, id);
        if (!media) {
          const error = new ValidationError('Image not found.');
          error.status = 404;
          throw error;
        }
        if (typeof req.body.alt === 'string') media.alt = singleLine(req.body.alt, 240);
        if (typeof req.body.caption === 'string') media.caption = singleLine(req.body.caption, 240);
        if (typeof req.body.pdf === 'boolean' && media.pdf !== req.body.pdf) {
          media.pdf = req.body.pdf;
          pdfChanged = true;
        }
      });
      if (pdfChanged) await regenerateIfAuto();
      return res.json(adminPayload());
    } catch (error) {
      return next(error);
    }
  });

  app.put('/api/admin/media/order', requireAdmin, async (req, res, next) => {
    try {
      const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(String) : null;
      if (!ids) throw new ValidationError('Expected an ids array.');
      let pdfOrderChanged = false;
      await store.update((draft) => {
        const currentIds = draft.media.map((item) => item.id);
        if (ids.length !== currentIds.length || new Set(ids).size !== ids.length) {
          throw new ValidationError('The image order must include every image exactly once.');
        }
        const byId = new Map(draft.media.map((item) => [item.id, item]));
        if (ids.some((id) => !byId.has(id))) throw new ValidationError('The image order includes an unknown image.');
        const previousPdfOrder = draft.media.filter((item) => item.pdf).map((item) => item.id).join('|');
        draft.media = ids.map((id) => byId.get(id));
        const nextPdfOrder = draft.media.filter((item) => item.pdf).map((item) => item.id).join('|');
        pdfOrderChanged = previousPdfOrder !== nextPdfOrder;
      });
      if (pdfOrderChanged) await regenerateIfAuto();
      return res.json(adminPayload());
    } catch (error) {
      return next(error);
    }
  });

  app.delete('/api/admin/media/:id', requireAdmin, async (req, res, next) => {
    try {
      const id = String(req.params.id || '');
      let removed = null;
      await store.update((draft) => {
        const index = draft.media.findIndex((item) => item.id === id);
        if (index < 0) {
          const error = new ValidationError('Image not found.');
          error.status = 404;
          throw error;
        }
        [removed] = draft.media.splice(index, 1);
      });
      if (removed && removed.source === 'upload' && UPLOAD_ID.test(id)) {
        const candidates = [
          path.join(store.uploadsDir, `${id}.jpg`),
          path.join(store.uploadsDir, 'thumbs', `${id}_thumb.jpg`),
          path.join(store.uploadsDir, 'pdf', `${id}_pdf.jpg`),
        ];
        await Promise.all(candidates.map((file) => fsp.rm(file, { force: true }).catch(() => undefined)));
      }
      if (removed && removed.pdf) await regenerateIfAuto();
      return res.json(adminPayload());
    } catch (error) {
      return next(error);
    }
  });

  // ---------------------------------------------------------------------
  // Admin PDF
  // ---------------------------------------------------------------------

  app.get('/api/admin/pdf', requireAdmin, (req, res) => {
    res.json(adminPayload().pdf);
  });

  app.post('/api/admin/pdf', requireAdmin, (req, res, next) => {
    pdfUpload(req, res, async (uploadFailure) => {
      if (uploadFailure) return next(uploadFailure);
      try {
        const file = req.file;
        if (!file || !file.buffer) throw new ValidationError('Choose a PDF file to upload.');
        if (file.buffer.length < 5 || file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
          throw new ValidationError('That file is not a valid PDF.');
        }
        await atomicWrite(store.customPdf, file.buffer);
        await store.setPdfState('custom');
        return res.json(adminPayload());
      } catch (error) {
        return next(error);
      }
    });
  });

  app.delete('/api/admin/pdf/custom', requireAdmin, async (req, res, next) => {
    try {
      await fsp.rm(store.customPdf, { force: true });
      await store.setPdfState('auto');
      await pdfService.generate();
      return res.json(adminPayload());
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/admin/pdf/generate', requireAdmin, async (req, res, next) => {
    try {
      await fsp.rm(store.customPdf, { force: true });
      await store.setPdfState('auto');
      await pdfService.generate();
      return res.json(adminPayload());
    } catch (error) {
      return next(error);
    }
  });

  // ---------------------------------------------------------------------
  // Static files and errors
  // ---------------------------------------------------------------------

  app.use('/uploads', express.static(store.uploadsDir, {
    index: false,
    fallthrough: true,
    setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=604800, immutable'),
  }));

  app.use(express.static(publicDir, {
    index: false,
    setHeaders: (res, filePath) => {
      if (/\.(jpe?g|png|webp|avif|svg|woff2?|ttf)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found.' });
  });

  app.use((req, res) => {
    res.status(404).type('text/plain').send('Not found');
  });

  // Error handler. Multer errors are converted into readable 400s.
  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof multer.MulterError) {
      const messages = {
        LIMIT_FILE_SIZE: 'The file is too large. Images can be up to 20 MB and the PDF up to 30 MB.',
        LIMIT_FILE_COUNT: 'Too many files in one upload. Add up to 8 images at a time.',
        LIMIT_UNEXPECTED_FILE: 'Unexpected file field.',
      };
      return res.status(400).json({ error: messages[error.code] || 'Upload failed.' });
    }
    const status = Number(error.status) || 500;
    if (status >= 500) console.error('[error]', error);
    return res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server. Please try again.' : error.message });
  });

  return {
    app,
    store,
    pdfService,
    ready,
    get auth() { return auth; },
    // Exposed for tests.
    _internals: { publicContent, contentScript, processImage },
  };
}

module.exports = { createApp, PdfService, publicContent, contentScript };
