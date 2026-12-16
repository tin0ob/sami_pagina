'use strict';

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function text(value, max = 400) {
  if (value == null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/\r\n/g, '\n').trim().slice(0, max);
}

function singleLine(value, max = 400) {
  return text(value, max).replace(/\s+/g, ' ').trim();
}

function bilingual(value, max = 400) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { en: text(value.en, max), es: text(value.es, max) };
  }
  return { en: text(value, max), es: text(value, max) };
}

function validateSite(input) {
  const source = input && typeof input === 'object' ? input : {};
  const worksInput = Array.isArray(source.works) ? source.works.slice(0, 12) : [];
  const site = {
    brand: singleLine(source.brand, 100) || 'Samuel Guajardo',
    role: bilingual(source.role, 80),
    bio: bilingual(source.bio, 4000),
    worksTitle: bilingual(source.worksTitle, 100),
    works: worksInput.map((work) => bilingual(work, 300)).filter((work) => work.en || work.es),
    contactEmail: singleLine(source.contactEmail, 160),
    instagram: singleLine(source.instagram, 300),
    whatsapp: singleLine(source.whatsapp, 40),
    cvLabel: bilingual(source.cvLabel, 60),
  };

  if (site.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(site.contactEmail)) {
    throw new ValidationError('Contact email is not a valid email address.');
  }
  if (site.instagram) {
    if (!/^https?:\/\//i.test(site.instagram)) {
      site.instagram = `https://www.instagram.com/${site.instagram.replace(/^@/, '')}`;
    }
    try {
      const parsed = new URL(site.instagram);
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
      site.instagram = parsed.toString().replace(/\/$/, '');
    } catch (_) {
      throw new ValidationError('Instagram must be a valid URL or account name.');
    }
  }
  if (site.whatsapp) {
    if (!/^[+()\d\s.\-]+$/.test(site.whatsapp)) {
      throw new ValidationError('WhatsApp must be a phone number, including the country code.');
    }
    const digits = site.whatsapp.replace(/\D/g, '');
    if (digits.length < 8 || digits.length > 15) {
      throw new ValidationError('WhatsApp number should contain between 8 and 15 digits, including the country code.');
    }
  }
  return site;
}

function validateCv(input) {
  const source = input && typeof input === 'object' ? input : {};
  const entriesInput = Array.isArray(source.entries) ? source.entries : [];
  if (entriesInput.length > 150) throw new ValidationError('The CV can hold at most 150 entries.');
  const entries = [];
  for (const entry of entriesInput) {
    if (!entry || typeof entry !== 'object') continue;
    const clean = {
      date: singleLine(entry.date, 60),
      role: singleLine(entry.role, 140),
      production: singleLine(entry.production, 180),
      credit: singleLine(entry.credit, 180),
    };
    if (clean.date || clean.role || clean.production || clean.credit) entries.push(clean);
  }
  return {
    name: singleLine(source.name, 100),
    title: singleLine(source.title, 140),
    sectionTitle: singleLine(source.sectionTitle, 180),
    btsTitle: singleLine(source.btsTitle, 80),
    entries,
    footer: singleLine(source.footer, 240),
  };
}

function validateContentPayload(payload) {
  if (!payload || typeof payload !== 'object') throw new ValidationError('Invalid content payload.');
  return {
    site: validateSite(payload.site),
    cv: validateCv(payload.cv),
  };
}

module.exports = {
  ValidationError,
  bilingual,
  singleLine,
  validateContentPayload,
  validateCv,
  validateSite,
};
