'use strict';

const crypto = require('node:crypto');

const COOKIE_NAME = 'sami_admin';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

function parseCookies(header) {
  const result = {};
  if (!header) return result;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(value);
    } catch (_) {
      result[key] = value;
    }
  }
  return result;
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

class AdminAuth {
  constructor({ password, secret, isProduction = false }) {
    this.password = String(password || '');
    this.secret = String(secret || '');
    this.isProduction = isProduction;
    this.failures = new Map();
    this._sweepTimer = setInterval(() => this._sweep(), 5 * 60 * 1000);
    this._sweepTimer.unref();
  }

  _sweep() {
    const now = Date.now();
    for (const [ip, record] of this.failures) {
      if (record.resetAt <= now) this.failures.delete(ip);
    }
  }

  _key(ip) {
    return String(ip || 'unknown');
  }

  isBlocked(ip) {
    const record = this.failures.get(this._key(ip));
    if (!record) return false;
    if (record.resetAt <= Date.now()) {
      this.failures.delete(this._key(ip));
      return false;
    }
    return record.count >= LOGIN_MAX_FAILURES;
  }

  noteFailure(ip) {
    const key = this._key(ip);
    const now = Date.now();
    const record = this.failures.get(key);
    if (!record || record.resetAt <= now) {
      this.failures.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    } else {
      record.count += 1;
    }
  }

  clearFailures(ip) {
    this.failures.delete(this._key(ip));
  }

  checkPassword(candidate) {
    if (!this.password) return false;
    return safeEqual(candidate, this.password);
  }

  createToken(now = Date.now()) {
    const payload = base64url(JSON.stringify({ exp: now + SESSION_TTL_MS, iat: now }));
    const signature = crypto.createHmac('sha256', this.secret).update(payload).digest('base64url');
    return `${payload}.${signature}`;
  }

  verifyToken(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) return false;
    const [payload, signature] = token.split('.');
    if (!payload || !signature) return false;
    const expected = crypto.createHmac('sha256', this.secret).update(payload).digest('base64url');
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return Number.isFinite(data.exp) && data.exp > Date.now();
    } catch (_) {
      return false;
    }
  }

  tokenFromRequest(req) {
    const cookies = parseCookies(req.headers.cookie);
    return cookies[COOKIE_NAME] || '';
  }

  isAuthenticated(req) {
    return this.verifyToken(this.tokenFromRequest(req));
  }

  _isSecure(req) {
    return req.secure || req.headers['x-forwarded-proto'] === 'https';
  }

  setCookie(req, res, token) {
    const parts = [
      `${COOKIE_NAME}=${encodeURIComponent(token)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ];
    if (this._isSecure(req)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  clearCookie(req, res) {
    const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
    if (this._isSecure(req)) parts.push('Secure');
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  middleware() {
    return (req, res, next) => {
      if (this.isAuthenticated(req)) return next();
      return res.status(401).json({ error: 'Authentication required.' });
    };
  }
}

module.exports = { AdminAuth, COOKIE_NAME, SESSION_TTL_MS, parseCookies };
