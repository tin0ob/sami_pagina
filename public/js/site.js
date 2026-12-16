/* Samuel Guajardo — portfolio. Repo design, vertical photo scroll. */
(function () {
  'use strict';

  const DATA = window.__SAMICONTENT__;
  const $ = (id) => document.getElementById(id);
  const pick = (value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value[state.lang] || value.en || value.es || '';
    }
    return value == null ? '' : String(value);
  };

  const state = {
    lang: (function () {
      try {
        return localStorage.getItem('sg:lang') || localStorage.getItem('sami:lang') || 'en';
      } catch (_) {
        return 'es';
      }
    })(),
  };
  if (state.lang !== 'es' && state.lang !== 'en') state.lang = 'es';

  if (!DATA || !DATA.site) return;

  const site = DATA.site;
  const media = Array.isArray(DATA.media) ? DATA.media.filter((item) => item && item.file) : [];
  const pdfUrl = DATA.pdfUrl || '/portfolio.pdf';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function cvFilename() {
    const name = String(site.brand || 'Samuel Guajardo')
      .replace(/[^\wÀ-ÿ -]+/g, '')
      .trim()
      .replace(/\s+/g, '-') || 'Samuel-Guajardo';
    return `${name}-Photo-Assistant-CV.pdf`;
  }

  function instagramHandle(url) {
    const value = String(url || '').trim();
    if (!value) return '';
    try {
      const path = new URL(value).pathname.replace(/\/+$/, '');
      const handle = path.split('/').filter(Boolean).pop();
      if (handle) return `@${handle}`;
    } catch (_) { /* fall through */ }
    return value.startsWith('@') ? value : `@${value.replace(/^.*\//, '')}`;
  }

  function applyState() {
    document.body.classList.toggle('en', state.lang === 'en');
    document.body.classList.toggle('negative', state.lang === 'es');
    document.documentElement.lang = state.lang;
    document.querySelectorAll('#lang-toggle button[data-lang]').forEach((button) => {
      const active = button.dataset.lang === state.lang;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  // -----------------------------------------------------------------------
  // Gallery — the carousel becomes a vertical scroll, one photo per screen
  // -----------------------------------------------------------------------

  function buildGallery() {
    const photos = $('photos');
    if (!photos) return;
    photos.innerHTML = '';

    media.forEach((item, index) => {
      const figure = document.createElement('figure');
      figure.className = 'photo';

      const image = document.createElement('img');
      image.src = item.file;
      image.alt = item.alt || `${site.brand || 'Samuel Guajardo'} — ${index + 1}`;
      image.width = Number(item.width) || 1600;
      image.height = Number(item.height) || 2400;
      image.loading = index < 2 ? 'eager' : 'lazy';
      image.decoding = 'async';
      image.draggable = false;
      image.addEventListener('error', () => {
        image.alt = `${site.brand || 'Samuel Guajardo'} — image unavailable`;
      });

      figure.appendChild(image);
      photos.appendChild(figure);
    });
  }

  // -----------------------------------------------------------------------
  // Biography, selected works and footer (text editable from the admin)
  // -----------------------------------------------------------------------

  function renderWorks(id, list) {
    const container = $(id);
    if (!container) return 0;
    container.innerHTML = '';
    const entries = Array.isArray(site.works) ? site.works : [];
    let count = 0;
    entries.forEach((work) => {
      const text = pick(work).trim();
      if (!text) return;
      const item = document.createElement('li');
      item.textContent = text;
      container.appendChild(item);
      count += 1;
    });
    return count;
  }

  function renderContent() {
    const brand = site.brand || 'Samuel Guajardo';
    const role = pick(site.role);
    const bio = pick(site.bio);

    document.title = `${brand} — ${role || 'Fotografía'}`;
    const metaDescription = document.querySelector('meta[name="description"]');
    if (metaDescription && bio) metaDescription.setAttribute('content', bio.slice(0, 170));

    const logo = $('hero-logo');
    if (logo) logo.alt = brand;

    $('bio-title').textContent = brand;
    $('bio-es').textContent = site.bio && site.bio.es ? site.bio.es : '';
    $('bio-en').textContent = site.bio && site.bio.en ? site.bio.en : '';

    const titleEs = site.worksTitle && site.worksTitle.es ? site.worksTitle.es : 'Obra';
    const titleEn = site.worksTitle && site.worksTitle.en ? site.worksTitle.en : 'Selected works';
    const countEs = renderWorks('works-es', state.lang);
    const countEn = renderWorks('works-en', state.lang);
    $('works-title-es').textContent = titleEs;
    $('works-title-en').textContent = titleEn;
    const hasEs = countEs > 0;
    const hasEn = countEn > 0;
    $('works-title-es').hidden = !hasEs;
    $('works-es').hidden = !hasEs;
    $('works-title-en').hidden = !hasEn;
    $('works-en').hidden = !hasEn;

    // Footer
    $('footer-brand').textContent = brand;
    const footerRole = $('footer-role');
    footerRole.textContent = role;
    footerRole.hidden = !role;

    const instagram = $('footer-instagram');
    const instagramText = $('footer-instagram-text');
    if (site.instagram) {
      instagram.hidden = false;
      instagram.href = site.instagram;
      const handle = instagramHandle(site.instagram);
      instagramText.textContent = handle;
      instagram.setAttribute('aria-label', `Instagram: ${handle}`);
    } else {
      instagram.hidden = true;
    }

    const email = $('footer-email');
    const emailText = $('footer-email-text');
    if (site.contactEmail) {
      email.hidden = false;
      email.href = `mailto:${site.contactEmail}`;
      emailText.textContent = site.contactEmail;
      email.setAttribute('aria-label', `Email: ${site.contactEmail}`);
    } else {
      email.hidden = true;
    }

    const whatsapp = $('footer-whatsapp');
    const whatsappText = $('footer-whatsapp-text');
    if (whatsapp) {
      let wa = String(site.whatsapp || '').trim();
      // No number yet: keep the footer format complete and let WhatsApp pick
      // a contact; the admin can set the real number at any time.
      let digits = wa.replace(/\D/g, '');
      if (digits.startsWith('00')) digits = digits.slice(2);
      const label = wa || 'WhatsApp';
      whatsapp.hidden = false;
      whatsapp.href = digits ? `https://wa.me/${digits}` : 'https://wa.me/';
      whatsappText.textContent = label;
      whatsapp.setAttribute('aria-label', `WhatsApp: ${label}`);
    }

    const cvLabel = pick(site.cvLabel) || (state.lang === 'es' ? 'Descargar CV' : 'Download CV');
    const cv = $('footer-cv');
    const cvText = $('footer-cv-label');
    cv.href = pdfUrl;
    cv.setAttribute('download', cvFilename());
    cv.setAttribute('type', 'application/pdf');
    cvText.textContent = cvLabel;
    cv.setAttribute('aria-label', cvLabel);

    applyState();
  }

  // -----------------------------------------------------------------------
  // Language toggle, dots navigation and hero reveal
  // -----------------------------------------------------------------------

  function bindUI() {
    const langToggle = $('lang-toggle');
    if (langToggle) {
      langToggle.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-lang]');
        if (!button) return;
        const next = button.dataset.lang;
        if (next !== 'es' && next !== 'en') return;
        state.lang = next;
        try {
          localStorage.setItem('sg:lang', next);
          localStorage.setItem('sami:lang', next);
        } catch (_) { /* noop */ }
        renderContent();
      });
    }

    const dots = $('dots');
    const sections = ['hero', 'gallery', 'bio'].map((id) => $(id)).filter(Boolean);
    if (dots) {
      dots.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-target]');
        if (!button) return;
        const target = $(button.dataset.target);
        if (!target) return;
        target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      });
    }

    function updateDots() {
      if (!dots || !sections.length) return;
      const probe = window.scrollY + window.innerHeight * 0.5;
      const tops = sections.map((element) => element.getBoundingClientRect().top + window.scrollY);
      let activeIndex = 0;
      for (let index = 0; index < tops.length; index += 1) {
        if (probe >= tops[index] - 2) activeIndex = index;
      }
      dots.querySelectorAll('button[data-target]').forEach((button) => {
        button.classList.toggle('active', button.dataset.target === sections[activeIndex].id);
      });
    }

    let ticking = false;
    window.addEventListener('scroll', () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(() => {
        ticking = false;
        updateDots();
      });
    }, { passive: true });
    window.addEventListener('resize', updateDots, { passive: true });
    updateDots();
    window.setTimeout(updateDots, 700);
  }

  function boot() {
    applyState();
    buildGallery();
    renderContent();
    bindUI();
    window.setTimeout(() => document.body.classList.add('hero-revealed'), 3000);
  }

  try {
    boot();
  } catch (error) {
    console.error(error);
  }
})();
