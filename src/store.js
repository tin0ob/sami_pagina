'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const CURRENT_SCHEMA = 2;

function clone(value) {
  return structuredClone(value);
}

async function atomicWrite(filePath, data) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  await fsp.writeFile(tempPath, data);
  await fsp.rename(tempPath, filePath);
}

class Store {
  constructor({ dataDir, seedFile, appRoot }) {
    this.dataDir = dataDir;
    this.seedFile = seedFile;
    this.appRoot = appRoot;
    this.contentFile = path.join(dataDir, 'content.json');
    this.uploadsDir = path.join(dataDir, 'uploads');
    this.generatedPdf = path.join(dataDir, 'portfolio.generated.pdf');
    this.customPdf = path.join(dataDir, 'portfolio.custom.pdf');
    this.content = null;
    this._saveQueue = Promise.resolve();
  }

  async init() {
    await fsp.mkdir(this.uploadsDir, { recursive: true });
    await fsp.mkdir(path.join(this.uploadsDir, 'thumbs'), { recursive: true });
    await fsp.mkdir(path.join(this.uploadsDir, 'pdf'), { recursive: true });

    if (!fs.existsSync(this.contentFile)) {
      const seed = await fsp.readFile(this.seedFile, 'utf8');
      await atomicWrite(this.contentFile, seed);
    }

    const raw = await fsp.readFile(this.contentFile, 'utf8');
    let content = JSON.parse(raw);

    if ((Number(content.schema) || 1) < CURRENT_SCHEMA) {
      // The first deployed version had a different public design and content
      // schema. Keep the uploaded/selected photo library but restore the repo
      // design's editable fields and CV defaults from the current seed.
      const seed = JSON.parse(await fsp.readFile(this.seedFile, 'utf8'));
      if (Array.isArray(content.media)) {
        seed.media = content.media.map((item) => ({
          ...item,
          // Clear the old placeholder alt text; real edits are preserved.
          alt: /^Production still \d+ — Samuel, photo assistant$/.test(item.alt || '') ? '' : (item.alt || ''),
        }));
      }
      if (content.pdfMode === 'custom') {
        seed.pdfMode = 'custom';
        seed.pdfUpdatedAt = content.pdfUpdatedAt || seed.pdfUpdatedAt;
      }
      content = seed;
      console.log('[migrate] content schema', raw.schema || 1, '→', CURRENT_SCHEMA);
    }

    this.content = this._normalise(content);
    // Persist migrations (e.g. newly added fields) without touching updatedAt.
    await atomicWrite(this.contentFile, JSON.stringify(this.content, null, 2) + '\n');
    return this.content;
  }

  _normalise(content) {
    if (!content || typeof content !== 'object') throw new Error('Invalid content file');
    if (!Array.isArray(content.media)) content.media = [];
    if (!content.site || typeof content.site !== 'object') content.site = {};
    if (!content.cv || typeof content.cv !== 'object') content.cv = {};
    if (!Object.prototype.hasOwnProperty.call(content.cv, 'btsTitle')) content.cv.btsTitle = 'BTS';
    if (content.pdfMode !== 'custom') content.pdfMode = 'auto';
    if (!content.pdfUpdatedAt) content.pdfUpdatedAt = content.updatedAt || new Date().toISOString();
    if (!content.updatedAt) content.updatedAt = new Date().toISOString();
    content.schema = CURRENT_SCHEMA;
    return content;
  }

  snapshot() {
    return clone(this.content);
  }

  /**
   * Mutate a copy of the content, persist it atomically, then swap it in.
   * Calls are queued so concurrent admin requests cannot lose changes.
   */
  async update(mutator, { touch = true } = {}) {
    const run = async () => {
      const draft = clone(this.content);
      const result = await mutator(draft);
      if (touch) draft.updatedAt = new Date().toISOString();
      this._normalise(draft);
      await atomicWrite(this.contentFile, JSON.stringify(draft, null, 2) + '\n');
      this.content = draft;
      return result;
    };
    const promise = this._saveQueue.then(run, run);
    this._saveQueue = promise.then(() => undefined, () => undefined);
    return promise;
  }

  async setPdfState(mode, updatedAt = new Date().toISOString()) {
    return this.update((draft) => {
      draft.pdfMode = mode;
      draft.pdfUpdatedAt = updatedAt;
    }, { touch: false });
  }

  getPdfPath() {
    if (this.content.pdfMode === 'custom' && fs.existsSync(this.customPdf)) return this.customPdf;
    return this.generatedPdf;
  }

  ensureSessionSecret() {
    if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
    const file = path.join(this.dataDir, '.session-secret');
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
    const secret = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(file, secret + '\n', { mode: 0o600 });
    return secret;
  }
}

module.exports = { Store, atomicWrite, clone, CURRENT_SCHEMA };
