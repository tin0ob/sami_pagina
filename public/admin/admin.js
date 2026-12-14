/* Samuel portfolio admin — vanilla JS, no build step. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const clone = (value) => structuredClone(value);
  const pad2 = (value) => String(value).padStart(2, '0');
  const MAX_WORKS = 12;
  const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
  const MAX_PDF_BYTES = 30 * 1024 * 1024;
  const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);

  const SITE_SECTIONS = [
    {
      id: 'profile',
      title: 'Profile & biography',
      description: 'Name, footer subtitle and the biography shown at the end of the site.',
      fields: [
        { key: 'brand', label: 'Name', type: 'text', max: 100, wide: true, hint: 'Bio title, footer wordmark and page title.' },
        { key: 'role', label: 'Footer subtitle', type: 'bi', max: 80, hint: 'Small line under the name in the footer.' },
        { key: 'bio', label: 'Biography', type: 'bi', max: 4000, textarea: true, rows: 6 },
      ],
    },
    {
      id: 'works',
      title: 'Selected works',
      description: 'The list under the biography. Leave it empty to hide the list.',
      fields: [
        { key: 'worksTitle', label: 'Section title', type: 'bi', max: 100 },
        { key: 'works', label: 'Works', type: 'works', hint: 'Up to 12 lines, one per row.' },
      ],
    },
    {
      id: 'contact',
      title: 'Contact & footer',
      description: 'Links shown in the footer: Instagram, email, WhatsApp and CV.',
      fields: [
        { key: 'contactEmail', label: 'Email', type: 'text', max: 160, wide: true, placeholder: 'name@example.com' },
        { key: 'instagram', label: 'Instagram URL or @handle', type: 'text', max: 300, wide: true, placeholder: 'https://instagram.com/… or @handle' },
        { key: 'whatsapp', label: 'WhatsApp number', type: 'text', max: 40, wide: true, placeholder: '+34 600 000 000', hint: 'Include the country code. Leave empty to keep a generic WhatsApp link.' },
        { key: 'cvLabel', label: 'CV link label', type: 'bi', max: 60 },
      ],
    },
  ];

  const state = {
    content: null,
    pdf: null,
    mediaDraft: [],
    removedIds: [],
    contentDirty: false,
    mediaDirty: false,
    saving: false,
    uploading: false,
    pdfBusy: false,
    activeTab: 'content',
    mediaFilter: 'all',
    toastTimer: null,
  };

  const isDirty = () => state.contentDirty || state.mediaDirty;

  // -----------------------------------------------------------------------
  // Helpers
  // -----------------------------------------------------------------------

  function getPath(object, path) {
    return path.split('.').reduce((current, key) => (current == null ? undefined : current[key]), object);
  }

  function setPath(object, path, value) {
    const keys = path.split('.');
    let current = object;
    for (let index = 0; index < keys.length - 1; index += 1) {
      const key = keys[index];
      if (current[key] == null || typeof current[key] !== 'object') current[key] = {};
      current = current[key];
    }
    current[keys[keys.length - 1]] = value;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'just now';
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(date);
  }

  function toast(message, type = 'info') {
    const element = $('toast');
    if (!element) return;
    element.textContent = message;
    element.dataset.type = type;
    element.classList.add('is-visible');
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => element.classList.remove('is-visible'), type === 'error' ? 6500 : 4200);
  }

  async function api(url, options = {}) {
    const request = { method: options.method || 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (options.body instanceof FormData) {
      request.body = options.body;
    } else if (options.body !== undefined) {
      request.headers['Content-Type'] = 'application/json';
      request.body = JSON.stringify(options.body);
    }
    let response;
    try {
      response = await fetch(url, request);
    } catch (_) {
      throw new Error('Could not reach the server. Check your connection and try again.');
    }
    let data = null;
    const type = response.headers.get('content-type') || '';
    if (type.includes('application/json')) {
      try { data = await response.json(); } catch (_) { data = null; }
    }
    if (!response.ok) {
      if (response.status === 401 && !url.endsWith('/api/admin/login')) {
        showLogin('Your session has expired. Enter the password to continue.');
      }
      throw new Error((data && data.error) || `Request failed (${response.status}).`);
    }
    return data;
  }

  // -----------------------------------------------------------------------
  // Save state UI
  // -----------------------------------------------------------------------

  function updateSaveUI() {
    const dirty = isDirty();
    const bar = $('save-bar');
    if (!bar) return;
    bar.classList.toggle('is-dirty', dirty);
    bar.classList.toggle('is-saving', state.saving);
    const text = $('save-text');
    if (text) {
      if (state.saving) text.textContent = 'Saving changes…';
      else if (dirty) text.textContent = 'Unsaved changes';
      else text.textContent = 'All changes saved';
    }
    const saveButton = $('save-btn');
    if (saveButton) {
      saveButton.disabled = !dirty || state.saving;
      saveButton.textContent = state.saving ? 'Saving…' : 'Save changes';
    }
    const discard = $('discard-btn');
    if (discard) discard.disabled = !dirty || state.saving;
    document.title = dirty ? '● Portfolio admin' : 'Portfolio admin';
  }

  function markDirty() {
    state.contentDirty = true;
    updateSaveUI();
  }

  function markMediaDirty() {
    state.mediaDirty = true;
    updateSaveUI();
  }

  function updateMediaCounts() {
    const total = state.mediaDraft.length;
    const pdfCount = state.mediaDraft.filter((item) => item.pdf).length;
    const badge = $('tab-media-count');
    if (badge) badge.textContent = String(total);
    const all = $('count-all');
    if (all) all.textContent = String(total);
    const pdf = $('count-pdf');
    if (pdf) pdf.textContent = String(pdfCount);
    const filterPdf = document.querySelector('#media-filters [data-media-filter="pdf"]');
    if (filterPdf && !filterPdf.classList.contains('is-active')) {
      filterPdf.title = `${pdfCount} photo${pdfCount === 1 ? '' : 's'} in the CV grid`;
    }
  }

  // -----------------------------------------------------------------------
  // Login / app views
  // -----------------------------------------------------------------------

  function syncHeaderHeight() {
    const header = document.querySelector('.admin-header');
    if (!header || $('app-view').hidden) return;
    const height = header.getBoundingClientRect().height;
    if (height > 0) document.documentElement.style.setProperty('--header-height', `${height}px`);
  }

  function showLogin(message) {
    $('app-view').hidden = true;
    $('login-view').hidden = false;
    const error = $('login-error');
    error.hidden = !message;
    error.textContent = message || '';
    $('login-password').value = '';
    document.title = 'Portfolio admin';
    window.setTimeout(() => $('login-password').focus(), 60);
  }

  function showLoginError(message) {
    const error = $('login-error');
    error.textContent = message;
    error.hidden = false;
  }

  // -----------------------------------------------------------------------
  // Site content form
  // -----------------------------------------------------------------------

  function makeLabel(text, hint) {
    const label = document.createElement('div');
    label.className = 'field-label';
    label.append(document.createTextNode(text));
    if (hint) {
      const small = document.createElement('span');
      small.className = 'field-hint';
      small.textContent = hint;
      label.append(small);
    }
    return label;
  }

  function makeTextControl(field, value, path, language) {
    let control;
    if (field.textarea) {
      control = document.createElement('textarea');
      control.rows = field.rows || 3;
    } else {
      control = document.createElement('input');
      control.type = 'text';
    }
    control.value = value == null ? '' : value;
    control.maxLength = field.max || 400;
    control.dataset.sitePath = path;
    control.dataset.siteField = field.key;
    if (language) {
      control.setAttribute('aria-label', `${field.label} (${language === 'en' ? 'English' : 'Spanish'})`);
      control.dataset.lang = language;
    } else {
      control.setAttribute('aria-label', field.label);
    }
    if (field.placeholder) control.placeholder = field.placeholder;
    return control;
  }

  function buildSiteField(field, sectionId) {
    const wrap = document.createElement('div');
    if (field.type === 'bi') {
      wrap.className = 'field field-bi';
      wrap.append(makeLabel(field.label, field.hint));
      const grid = document.createElement('div');
      grid.className = 'bi-grid';
      ['en', 'es'].forEach((language) => {
        const cell = document.createElement('div');
        cell.className = 'bi-cell';
        const control = makeTextControl(field, getPath(state.content.site, `${field.key}.${language}`), `${field.key}.${language}`, language);
        const tag = document.createElement('span');
        tag.className = `lang-tag${field.textarea ? ' is-textarea' : ''}`;
        tag.textContent = language.toUpperCase();
        cell.append(control, tag);
        grid.append(cell);
      });
      wrap.append(grid);
      return wrap;
    }

    if (field.type === 'works') {
      wrap.className = 'field field-bi';
      wrap.append(makeLabel(field.label, field.hint));
      const editor = document.createElement('div');
      editor.className = 'facts-editor';
      const works = Array.isArray(state.content.site.works) ? state.content.site.works : [];
      works.forEach((work, index) => {
        const row = document.createElement('div');
        row.className = 'fact-row';
        const grid = document.createElement('div');
        grid.className = 'bi-grid';
        ['en', 'es'].forEach((language) => {
          const cell = document.createElement('div');
          cell.className = 'bi-cell';
          const input = document.createElement('input');
          input.type = 'text';
          input.maxLength = 300;
          input.value = work[language] || '';
          input.placeholder = language === 'en' ? 'e.g. Editorial for …' : 'p. ej. Editorial para …';
          input.dataset.workIndex = String(index);
          input.dataset.workLang = language;
          input.setAttribute('aria-label', `Work ${index + 1} (${language === 'en' ? 'English' : 'Spanish'})`);
          const tag = document.createElement('span');
          tag.className = 'lang-tag';
          tag.textContent = language.toUpperCase();
          cell.append(input, tag);
          grid.append(cell);
        });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'fact-remove';
        remove.dataset.action = 'remove-work';
        remove.dataset.workIndex = String(index);
        remove.setAttribute('aria-label', `Remove work ${index + 1}`);
        remove.title = 'Remove work';
        remove.textContent = '×';
        row.append(grid, remove);
        editor.append(row);
      });
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'btn btn-outline btn-small facts-add';
      add.dataset.action = 'add-work';
      add.textContent = '+ Add work';
      add.disabled = works.length >= MAX_WORKS;
      editor.append(add);
      wrap.append(editor);
      return wrap;
    }

    wrap.className = `field${field.wide ? ' field-wide' : ''}`;
    const control = makeTextControl(field, getPath(state.content.site, field.key), field.key);
    const id = `site-${sectionId}-${field.key.replace(/[^a-z0-9]/gi, '-').toLowerCase()}`;
    control.id = id;
    const label = document.createElement('label');
    label.className = 'field-label';
    label.htmlFor = id;
    label.textContent = field.label;
    if (field.hint) {
      const small = document.createElement('span');
      small.className = 'field-hint';
      small.textContent = field.hint;
      label.append(small);
    }
    wrap.append(label, control);
    return wrap;
  }

  function renderSiteForm() {
    const container = $('content-form');
    if (!container) return;
    container.replaceChildren();
    SITE_SECTIONS.forEach((section) => {
      const sectionElement = document.createElement('section');
      sectionElement.className = 'form-section';
      const head = document.createElement('div');
      head.className = 'form-section-head';
      const title = document.createElement('h2');
      title.textContent = section.title;
      const description = document.createElement('p');
      description.textContent = section.description;
      head.append(title, description);
      const grid = document.createElement('div');
      grid.className = 'form-grid';
      section.fields.forEach((field) => grid.append(buildSiteField(field, section.id)));
      sectionElement.append(head, grid);
      container.append(sectionElement);
    });
  }

  // -----------------------------------------------------------------------
  // CV form
  // -----------------------------------------------------------------------

  function renderCvMeta() {
    document.querySelectorAll('[data-cv-meta]').forEach((input) => {
      input.value = state.content.cv[input.dataset.cvMeta] || '';
    });
  }

  function renderCvEntries() {
    const container = $('cv-entries');
    if (!container) return;
    const entries = Array.isArray(state.content.cv.entries) ? state.content.cv.entries : (state.content.cv.entries = []);
    container.replaceChildren();
    const definitions = [
      ['date', 'Date', 'Nov 2026', 60],
      ['role', 'Role', '1st Photo Assistant', 140],
      ['production', 'Production / client', 'House of Wunder', 180],
      ['credit', 'Credit', 'Photographer: Patrick Art', 180],
    ];
    entries.forEach((entry, index) => {
      const row = document.createElement('div');
      row.className = 'cv-row';
      row.dataset.index = String(index);
      definitions.forEach(([field, label, placeholder, maxLength]) => {
        const input = document.createElement('input');
        input.type = 'text';
        input.value = entry[field] || '';
        input.placeholder = placeholder;
        input.maxLength = maxLength;
        input.dataset.cvField = field;
        input.setAttribute('aria-label', `${label}, entry ${index + 1}`);
        row.append(input);
      });
      const actions = document.createElement('div');
      actions.className = 'cv-row-actions';
      const makeButton = (action, symbol, title, disabled) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'icon-btn';
        button.dataset.cvAction = action;
        button.dataset.index = String(index);
        button.title = title;
        button.setAttribute('aria-label', `${title}, entry ${index + 1}`);
        button.textContent = symbol;
        button.disabled = Boolean(disabled);
        return button;
      };
      actions.append(
        makeButton('up', '↑', 'Move up', index === 0),
        makeButton('down', '↓', 'Move down', index === entries.length - 1),
        makeButton('remove', '×', 'Remove entry', false),
      );
      row.append(actions);
      container.append(row);
    });
    const empty = $('cv-empty');
    if (empty) empty.hidden = entries.length > 0;
  }

  function renderCvForm() {
    renderCvMeta();
    renderCvEntries();
  }

  // -----------------------------------------------------------------------
  // PDF card
  // -----------------------------------------------------------------------

  function renderPdfCard() {
    if (!state.content) return;
    const custom = state.content.pdfMode === 'custom';
    const card = $('pdf-card');
    card.classList.toggle('is-custom', custom);
    $('pdf-title').textContent = custom ? 'Custom PDF uploaded' : 'Generated from your CV entries';
    $('pdf-description').textContent = custom
      ? 'The file at /portfolio.pdf is currently the PDF you uploaded. Changes to the CV entries below are saved, but they will not change this PDF until you generate it from the entries.'
      : 'The file at /portfolio.pdf is rebuilt from this CV every time you save. Page one holds the list; the photos marked “CV grid” fill automatically fitting pages after it.';
    const updated = state.content.pdfUpdatedAt || state.content.updatedAt;
    $('pdf-meta').textContent = `Last updated ${formatDate(updated)} · served at /portfolio.pdf`;
    const url = state.content.pdfUrl || '/portfolio.pdf';
    $('pdf-preview').href = url;
    $('pdf-download').href = url;
    $('pdf-upload-label').textContent = custom ? 'Replace with another PDF' : 'Upload replacement PDF';
    $('pdf-remove').hidden = !custom;
    $('pdf-generate').textContent = custom ? 'Generate from CV entries' : 'Rebuild from CV entries';
    $('pdf-note').textContent = custom
      ? 'Uploading a new PDF, generating from the entries or removing the custom file replaces /portfolio.pdf immediately for visitors.'
      : 'Prefer a hand-designed CV? Upload a PDF and it replaces the generated one straight away. You can always return to the generated version.';
  }

  function setPdfBusy(busy) {
    state.pdfBusy = busy;
    const card = $('pdf-card');
    if (card) card.classList.toggle('is-busy', busy);
    const input = $('pdf-input');
    if (input) input.disabled = busy;
    ['pdf-generate', 'pdf-remove'].forEach((id) => {
      const button = $(id);
      if (button) button.disabled = busy;
    });
  }

  // -----------------------------------------------------------------------
  // Media
  // -----------------------------------------------------------------------

  function updateFilterButtons() {
    document.querySelectorAll('#media-filters button[data-media-filter]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.mediaFilter === state.mediaFilter);
    });
  }

  function renderMedia() {
    const grid = $('media-grid');
    if (!grid) return;
    const scrollY = window.scrollY;
    const items = state.mediaDraft.map((media, index) => ({ media, index })).filter(({ media }) => {
      if (state.mediaFilter === 'pdf') return Boolean(media.pdf);
      return true;
    });
    if (!items.length) {
      grid.innerHTML = '';
      const empty = $('media-empty');
      if (empty) {
        empty.hidden = false;
        empty.querySelector('strong').textContent = state.mediaDraft.length ? 'No photos in the CV grid yet.' : 'No photos here yet.';
        empty.querySelector('span').textContent = state.mediaDraft.length
          ? 'Turn on “CV grid” on a photo below, or switch back to “All”.'
          : 'Add the first image using the box above.';
      }
      updateMediaCounts();
      window.scrollTo(0, scrollY);
      return;
    }
    const empty = $('media-empty');
    if (empty) empty.hidden = true;

    grid.innerHTML = items.map(({ media, index }) => {
      const total = state.mediaDraft.length;
      const name = media.originalName || media.id;
      const filename = name.length > 38 ? `…${name.slice(-37)}` : name;
      return `
        <article class="media-card" data-id="${escapeHtml(media.id)}">
          <div class="media-thumb">
            <img src="${escapeHtml(media.thumb || media.file)}" alt="" loading="lazy" decoding="async">
            <span class="media-order">${pad2(index + 1)} / ${pad2(total)}</span>
            ${media.pdf ? '<span class="media-pdf-badge">CV grid</span>' : ''}
          </div>
          <div class="media-body">
            <div class="media-filename" title="${escapeHtml(name)}">${escapeHtml(filename)}</div>
            <label class="field">
              <span class="field-label">Alt text <span class="field-hint">accessibility</span></span>
              <input class="media-input" type="text" maxlength="240" data-media-field="alt" value="${escapeHtml(media.alt || '')}" placeholder="Describe the photo briefly">
            </label>
            <div class="media-actions">
              <button type="button" class="cv-toggle" data-media-action="toggle-pdf" aria-pressed="${media.pdf ? 'true' : 'false'}" title="Include this photo in the CV image grid">CV grid</button>
              <button type="button" class="icon-btn" data-media-action="up" title="Move earlier" aria-label="Move ${escapeHtml(name)} earlier" ${index === 0 ? 'disabled' : ''}>↑</button>
              <button type="button" class="icon-btn" data-media-action="down" title="Move later" aria-label="Move ${escapeHtml(name)} later" ${index === total - 1 ? 'disabled' : ''}>↓</button>
              <button type="button" class="icon-btn danger push-right" data-media-action="remove" title="Remove photo" aria-label="Remove ${escapeHtml(name)}">×</button>
            </div>
          </div>
        </article>
      `;
    }).join('');
    updateMediaCounts();
    window.scrollTo(0, scrollY);
  }

  function setUploading(message) {
    const zone = $('drop-zone');
    const status = $('upload-status');
    const choose = $('choose-images');
    const input = $('image-input');
    state.uploading = Boolean(message);
    if (zone) zone.classList.toggle('is-uploading', Boolean(message));
    if (status) {
      status.hidden = !message;
      status.textContent = message || '';
    }
    if (choose) choose.disabled = Boolean(message);
    if (input) input.disabled = Boolean(message);
  }

  // -----------------------------------------------------------------------
  // Load / reset
  // -----------------------------------------------------------------------

  function applyLoaded(data) {
    state.content = data.content;
    state.pdf = data.pdf || null;
    state.mediaDraft = clone(state.content.media || []);
    state.removedIds = [];
    state.contentDirty = false;
    state.mediaDirty = false;
    state.saving = false;
    state.mediaFilter = 'all';
    updateFilterButtons();
    renderSiteForm();
    renderCvForm();
    renderPdfCard();
    renderMedia();
    updateMediaCounts();
    updateSaveUI();
  }

  function applyFullPayload(data) {
    state.content = data.content;
    state.pdf = data.pdf || state.pdf;
    state.mediaDraft = clone(state.content.media || []);
    state.removedIds = [];
    state.mediaDirty = false;
    state.contentDirty = false;
    state.saving = false;
    renderPdfCard();
    renderMedia();
    updateMediaCounts();
    updateSaveUI();
  }

  async function saveMediaConfig() {
    const remove = state.removedIds.slice();
    const order = state.mediaDraft.map((item) => item.id);
    const updates = state.mediaDraft.map((item) => ({
      id: item.id,
      alt: item.alt || '',
      caption: item.caption || '',
      pdf: Boolean(item.pdf),
    }));
    const data = await api('/api/admin/media/config', { method: 'PUT', body: { remove, order, updates } });

    state.content.media = data.content.media;
    state.content.updatedAt = data.content.updatedAt;
    state.content.pdfMode = data.content.pdfMode;
    state.content.pdfUpdatedAt = data.content.pdfUpdatedAt;
    state.content.pdfUrl = data.content.pdfUrl;
    state.mediaDraft = clone(data.content.media);
    state.removedIds = [];
    state.mediaDirty = false;
    renderPdfCard();
    renderMedia();
    updateMediaCounts();
    updateSaveUI();
  }

  async function saveContent() {
    const data = await api('/api/admin/content', {
      method: 'PUT',
      body: {
        site: state.content.site,
        cv: state.content.cv,
      },
    });
    state.content = data.content;
    state.pdf = data.pdf || state.pdf;
    state.mediaDraft = clone(state.content.media || []);
    state.removedIds = [];
    state.mediaDirty = false;
    state.contentDirty = false;
    renderPdfCard();
    renderMedia();
    updateMediaCounts();
    updateSaveUI();
  }

  async function saveAll(options = {}) {
    if (state.saving) return false;
    if (!isDirty()) return true;
    state.saving = true;
    updateSaveUI();
    try {
      if (state.mediaDirty) await saveMediaConfig();
      if (state.contentDirty) await saveContent();
      state.saving = false;
      updateSaveUI();
      if (!options.silent) {
        const message = state.content.pdfMode === 'custom'
          ? 'Changes saved. The custom PDF is still the active file.'
          : 'Changes saved. The CV PDF was rebuilt.';
        toast(message, 'success');
      }
      return true;
    } catch (error) {
      state.saving = false;
      updateSaveUI();
      toast(error.message || 'Could not save the changes.', 'error');
      return false;
    }
  }

  async function discardChanges() {
    if (!isDirty() || state.saving) return;
    if (!window.confirm('Discard all unsaved changes?')) return;
    try {
      const data = await api('/api/admin/content');
      const activeTab = state.activeTab;
      applyLoaded(data);
      showTab(activeTab);
      toast('Unsaved changes discarded.');
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  // -----------------------------------------------------------------------
  // Uploads and PDF actions
  // -----------------------------------------------------------------------

  async function handleFiles(fileList) {
    if (state.uploading || state.saving) return;
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (files.length > 8) {
      toast('Add up to 8 photos at a time.', 'error');
      return;
    }
    const badType = files.find((file) => !ALLOWED_IMAGE_TYPES.has(file.type) && !/\.(jpe?g|png|webp|avif)$/i.test(file.name));
    if (badType) {
      toast(`“${badType.name}” is not supported. Use JPG, PNG, WebP or AVIF.`, 'error');
      return;
    }
    const tooBig = files.find((file) => file.size > MAX_IMAGE_BYTES);
    if (tooBig) {
      toast(`“${tooBig.name}” is larger than 20 MB.`, 'error');
      return;
    }

    if (isDirty()) {
      const saved = await saveAll({ silent: true });
      if (!saved) return;
    }

    setUploading(`Uploading and optimising ${files.length} photo${files.length === 1 ? '' : 's'}…`);
    try {
      const data = new FormData();
      files.forEach((file) => data.append('images', file, file.name));
      const pdfToggle = $('upload-in-pdf');
      data.append('includeInPdf', pdfToggle && pdfToggle.checked ? 'true' : 'false');
      const result = await api('/api/admin/media', { method: 'POST', body: data });

      state.content = result.content;
      state.pdf = result.pdf || state.pdf;
      state.mediaDraft = clone(state.content.media || []);
      state.removedIds = [];
      state.mediaDirty = false;
      state.contentDirty = false;
      state.mediaFilter = 'all';
      updateFilterButtons();
      renderPdfCard();
      renderMedia();
      updateMediaCounts();
      updateSaveUI();

      const added = Array.isArray(result.added) ? result.added.length : 0;
      let message = `Added ${added} photo${added === 1 ? '' : 's'}.`;
      if (result.errors && result.errors.length) message += ` Some failed: ${result.errors.join(' ')}`;
      toast(message, result.errors && result.errors.length ? 'info' : 'success');
    } catch (error) {
      toast(error.message || 'The upload failed.', 'error');
    } finally {
      setUploading(null);
      const input = $('image-input');
      if (input) input.value = '';
    }
  }

  async function uploadReplacementPdf(file) {
    if (state.pdfBusy || !file) return;
    if (file.size > MAX_PDF_BYTES) {
      toast('The PDF is larger than 30 MB.', 'error');
      return;
    }
    if (isDirty()) {
      const saved = await saveAll({ silent: true });
      if (!saved) return;
    }
    setPdfBusy(true);
    try {
      const data = new FormData();
      data.append('pdf', file, file.name);
      const result = await api('/api/admin/pdf', { method: 'POST', body: data });
      applyFullPayload(result);
      toast('Custom PDF uploaded. It is now live at /portfolio.pdf.', 'success');
    } catch (error) {
      toast(error.message || 'The PDF upload failed.', 'error');
    } finally {
      setPdfBusy(false);
      const input = $('pdf-input');
      if (input) input.value = '';
    }
  }

  async function generatePdf() {
    if (state.pdfBusy) return;
    const custom = state.content.pdfMode === 'custom';
    if (custom && !window.confirm('Replace the uploaded custom PDF with one generated from the CV entries above?')) return;
    if (isDirty()) {
      const saved = await saveAll({ silent: true });
      if (!saved) return;
    }
    setPdfBusy(true);
    try {
      const result = await api('/api/admin/pdf/generate', { method: 'POST' });
      applyFullPayload(result);
      toast('CV PDF rebuilt from the entries and selected photos.', 'success');
    } catch (error) {
      toast(error.message || 'The PDF could not be generated.', 'error');
    } finally {
      setPdfBusy(false);
    }
  }

  async function removeCustomPdf() {
    if (state.pdfBusy || state.content.pdfMode !== 'custom') return;
    if (!window.confirm('Remove the uploaded PDF and go back to the PDF generated from your CV entries?')) return;
    if (isDirty()) {
      const saved = await saveAll({ silent: true });
      if (!saved) return;
    }
    setPdfBusy(true);
    try {
      const result = await api('/api/admin/pdf/custom', { method: 'DELETE' });
      applyFullPayload(result);
      toast('Custom PDF removed. The generated CV is live again.', 'success');
    } catch (error) {
      toast(error.message || 'The custom PDF could not be removed.', 'error');
    } finally {
      setPdfBusy(false);
    }
  }

  // -----------------------------------------------------------------------
  // Tabs & header
  // -----------------------------------------------------------------------

  function showTab(name) {
    state.activeTab = name;
    document.querySelectorAll('#admin-tabs .admin-tab').forEach((button) => {
      const active = button.dataset.tab === name;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.hidden = panel.dataset.panel !== name;
    });
    window.scrollTo(0, 0);
  }

  // -----------------------------------------------------------------------
  // Event binding
  // -----------------------------------------------------------------------

  function bindEvents() {
    const loginForm = $('login-form');
    loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const password = $('login-password').value;
      if (!password) {
        showLoginError('Enter your password.');
        return;
      }
      const button = $('login-submit');
      button.disabled = true;
      button.textContent = 'Checking…';
      try {
        await api('/api/admin/login', { method: 'POST', body: { password } });
        await enterApp();
      } catch (error) {
        showLoginError(error.message || 'Could not sign in.');
      } finally {
        button.disabled = false;
        button.textContent = 'Enter';
      }
    });

    $('admin-tabs').addEventListener('click', (event) => {
      const button = event.target.closest('[data-tab]');
      if (button) showTab(button.dataset.tab);
    });
    $('admin-brand').addEventListener('click', () => showTab('content'));

    $('save-btn').addEventListener('click', () => saveAll());
    $('discard-btn').addEventListener('click', discardChanges);
    $('logout-btn').addEventListener('click', async () => {
      try { await api('/api/admin/logout', { method: 'POST' }); } catch (_) { /* show login anyway */ }
      state.contentDirty = false;
      state.mediaDirty = false;
      showLogin();
    });

    // Site content
    const contentForm = $('content-form');
    contentForm.addEventListener('input', (event) => {
      const target = event.target;
      if (target.dataset.sitePath) {
        setPath(state.content.site, target.dataset.sitePath, target.value);
        markDirty();
      } else if (target.dataset.workIndex != null && target.dataset.workLang) {
        const works = state.content.site.works || (state.content.site.works = []);
        const work = works[Number(target.dataset.workIndex)];
        if (work) work[target.dataset.workLang] = target.value;
        markDirty();
      }
    });
    contentForm.addEventListener('click', (event) => {
      const button = event.target.closest('[data-action]');
      if (!button) return;
      const works = state.content.site.works || (state.content.site.works = []);
      if (button.dataset.action === 'add-work') {
        if (works.length >= MAX_WORKS) return;
        works.push({ en: '', es: '' });
        markDirty();
        renderSiteForm();
        const index = works.length - 1;
        window.setTimeout(() => {
          const next = contentForm.querySelector(`[data-work-index="${index}"][data-work-lang="en"]`);
          if (next) next.focus();
        }, 0);
      } else if (button.dataset.action === 'remove-work') {
        works.splice(Number(button.dataset.workIndex), 1);
        markDirty();
        renderSiteForm();
      }
    });

    // CV
    const cvPanel = $('panel-cv');
    cvPanel.addEventListener('input', (event) => {
      const target = event.target;
      if (target.dataset.cvMeta) {
        state.content.cv[target.dataset.cvMeta] = target.value;
        markDirty();
      } else if (target.dataset.cvField) {
        const row = target.closest('.cv-row');
        if (!row) return;
        const entry = state.content.cv.entries[Number(row.dataset.index)];
        if (!entry) return;
        entry[target.dataset.cvField] = target.value;
        markDirty();
      }
    });
    cvPanel.addEventListener('click', (event) => {
      if (event.target.closest('#add-cv-entry')) {
        state.content.cv.entries.push({ date: '', role: '', production: '', credit: '' });
        markDirty();
        renderCvEntries();
        const rows = cvPanel.querySelectorAll('.cv-row');
        const last = rows[rows.length - 1];
        if (last) {
          last.scrollIntoView({ block: 'center', behavior: 'smooth' });
          const dateInput = last.querySelector('input[data-cv-field="date"]');
          if (dateInput) dateInput.focus();
        }
        return;
      }
      const actionButton = event.target.closest('[data-cv-action]');
      if (!actionButton) return;
      const index = Number(actionButton.dataset.index);
      const entries = state.content.cv.entries;
      const action = actionButton.dataset.cvAction;
      if (action === 'up' && index > 0) {
        [entries[index - 1], entries[index]] = [entries[index], entries[index - 1]];
      } else if (action === 'down' && index < entries.length - 1) {
        [entries[index + 1], entries[index]] = [entries[index], entries[index + 1]];
      } else if (action === 'remove') {
        entries.splice(index, 1);
      } else {
        return;
      }
      markDirty();
      renderCvEntries();
    });

    // PDF actions
    $('pdf-input').addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      uploadReplacementPdf(file);
    });
    $('pdf-generate').addEventListener('click', generatePdf);
    $('pdf-remove').addEventListener('click', removeCustomPdf);

    // Images
    const mediaGrid = $('media-grid');
    mediaGrid.addEventListener('input', (event) => {
      const target = event.target;
      if (!target.dataset.mediaField) return;
      const card = target.closest('.media-card');
      if (!card) return;
      const item = state.mediaDraft.find((entry) => entry.id === card.dataset.id);
      if (!item) return;
      item[target.dataset.mediaField] = target.value;
      markMediaDirty();
    });
    mediaGrid.addEventListener('click', (event) => {
      const button = event.target.closest('[data-media-action]');
      if (!button) return;
      const card = button.closest('.media-card');
      if (!card) return;
      const index = state.mediaDraft.findIndex((entry) => entry.id === card.dataset.id);
      if (index < 0) return;
      const item = state.mediaDraft[index];
      const action = button.dataset.mediaAction;
      if (action === 'toggle-pdf') {
        item.pdf = !item.pdf;
        markMediaDirty();
        renderMedia();
      } else if (action === 'up' || action === 'down') {
        const swapWith = action === 'up' ? index - 1 : index + 1;
        if (swapWith < 0 || swapWith >= state.mediaDraft.length) return;
        [state.mediaDraft[index], state.mediaDraft[swapWith]] = [state.mediaDraft[swapWith], state.mediaDraft[index]];
        markMediaDirty();
        renderMedia();
      } else if (action === 'remove') {
        const name = item.originalName || 'this photo';
        if (!window.confirm(`Remove “${name}” from the site? It will be applied when you save.`)) return;
        state.mediaDraft.splice(index, 1);
        state.removedIds.push(item.id);
        markMediaDirty();
        renderMedia();
      }
    });

    $('media-filters').addEventListener('click', (event) => {
      const button = event.target.closest('[data-media-filter]');
      if (!button) return;
      state.mediaFilter = button.dataset.mediaFilter;
      updateFilterButtons();
      renderMedia();
    });

    // Upload
    const choose = $('choose-images');
    const imageInput = $('image-input');
    choose.addEventListener('click', () => imageInput.click());
    imageInput.addEventListener('change', (event) => {
      handleFiles(event.target.files);
    });
    const zone = $('drop-zone');
    ['dragenter', 'dragover'].forEach((type) => {
      zone.addEventListener(type, (event) => {
        event.preventDefault();
        if (!state.uploading) zone.classList.add('is-dragover');
      });
    });
    ['dragleave', 'dragend'].forEach((type) => {
      zone.addEventListener(type, (event) => {
        if (event.target === zone) zone.classList.remove('is-dragover');
      });
    });
    zone.addEventListener('drop', (event) => {
      event.preventDefault();
      zone.classList.remove('is-dragover');
      if (event.dataTransfer && event.dataTransfer.files) handleFiles(event.dataTransfer.files);
    });

    window.addEventListener('beforeunload', (event) => {
      if (!isDirty()) return;
      event.preventDefault();
      event.returnValue = '';
    });

    if ('ResizeObserver' in window) {
      const header = document.querySelector('.admin-header');
      new ResizeObserver(syncHeaderHeight).observe(header);
    }
    window.addEventListener('resize', syncHeaderHeight, { passive: true });
  }

  async function enterApp() {
    const data = await api('/api/admin/content');
    applyLoaded(data);
    $('login-view').hidden = true;
    $('app-view').hidden = false;
    syncHeaderHeight();
    window.setTimeout(syncHeaderHeight, 80);
    showTab(state.activeTab || 'content');
  }

  async function init() {
    bindEvents();
    try {
      const session = await api('/api/admin/session');
      if (session.authenticated) await enterApp();
      else showLogin();
    } catch (error) {
      showLogin(error.message || 'Could not reach the server.');
    }
  }

  init();
})();
