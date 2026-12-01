'use strict';

const invalid = message => Object.assign(new Error(message), { status: 400, expose: true });
const integer = (value, minimum = 1, maximum = Number.MAX_SAFE_INTEGER) =>
  (typeof value === 'string' || typeof value === 'number') && /^\d+$/.test(String(value)) &&
  Number.isSafeInteger(Number(value)) && Number(value) >= minimum && Number(value) <= maximum;
const validDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value)) return false;
  const date = new Date(value.slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.slice(0, 10) && Number.isFinite(Date.parse(value));
};

function validateRequest(req, res, next) {
  try {
    for (const [key, value] of Object.entries(req.query || {})) {
      if (typeof value !== 'string' || value.length > 2000 || /[\x00]/.test(value)) throw invalid('Invalid query field.');
      if (['page', 'limit', 'offset'].includes(key) && value !== '' && !integer(value, key === 'offset' ? 0 : 1, key === 'page' ? 1000000 : 100000)) throw invalid('Invalid pagination.');
      if (['category_id', 'department_id', 'location_id'].includes(key) && value !== '' &&
          !(['location_id', 'category_id'].includes(key) && value === 'none') && !integer(value, 0)) throw invalid('Invalid filter ID.');
      if (['date_from', 'date_to'].includes(key) && value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !validDate(value))) throw invalid('Invalid date filter.');
      // Existing endpoints have fixed ORDER BY clauses; no client SQL identifiers.
      if (['sort', 'sort_by', 'order_by', 'direction', 'order'].includes(key) && value) throw invalid('Sorting is fixed for this endpoint.');
    }
    const body = req.body;
    if (body !== undefined) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Invalid request body.');
      if (Object.keys(body).length > 100) throw invalid('Too many request fields.');
      for (const [key, value] of Object.entries(body)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key)) throw invalid('Invalid request field.');
        if (key === 'asset_ids') {
          if (!Array.isArray(value) || value.length > 10000 || value.some(id => !integer(id))) throw invalid('Invalid asset IDs.');
          continue;
        }
        if (key === 'recipients' && Array.isArray(value)) {
          if (value.length > 20 || value.some(v => typeof v !== 'string' || v.length > 254)) throw invalid('Invalid recipients.');
          continue;
        }
        if (value === null) continue;
        if (!['string', 'number', 'boolean'].includes(typeof value) ||
            (typeof value === 'number' && !Number.isFinite(value))) throw invalid('Invalid request field type.');
        if (typeof value === 'string' && (value.length > 65535 || value.includes('\0'))) throw invalid('Invalid request field length.');
        if (['purchase_date', 'warranty_expiry', 'assigned_at', 'returned_at', 'date_reported',
          'date_received', 'date_completed', 'separation_date'].includes(key) && value !== '' && !validDate(value)) throw invalid('Invalid date.');
        const businessEmployeeCode = key === 'employee_id' && /^\/api\/(employees|users)(\/|$)/.test(req.path);
        if (['asset_id', 'employee_id', 'category_id', 'department_id', 'location_id', 'technician_id',
          'actual_location_id', 'actual_employee_id'].includes(key) && !businessEmployeeCode && String(value).trim() !== '' && !integer(value)) throw invalid('Invalid record ID.');
        if (['purchase_cost', 'parts_cost', 'labor_cost'].includes(key) && value !== '' &&
          (!['number', 'string'].includes(typeof value) || !/^\d+(\.\d+)?$/.test(String(value)) || !Number.isFinite(Number(value)))) throw invalid('Invalid cost.');
      }
    }
    if (req.path === '/api/auth/login') {
      if (typeof body?.username !== 'string' || !body.username.trim() || body.username.length > 50 ||
          typeof body?.password !== 'string' || !body.password || Buffer.byteLength(body.password, 'utf8') > 72) throw invalid('Invalid username or password.');
    }
    next();
  } catch (error) { next(error); }
}

function validateId(req, res, next, value) {
  if (!integer(value)) return res.status(400).json({ message: 'Invalid record ID.' });
  next();
}

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Preserve inline scripts, CDN libraries, camera scanning and PDF/print frames.
  res.setHeader('Content-Security-Policy', "object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  const json = res.json;
  res.json = function (body) {
    if (res.statusCode >= 400 && body && typeof body === 'object' && !Array.isArray(body)) {
      body = { ...body };
      for (const key of ['error', 'stack', 'sql', 'sqlMessage', 'sqlState', 'errno']) delete body[key];
      if (res.statusCode >= 500) body.message = 'Unable to complete the request. Please try again.';
    }
    return json.call(this, body);
  };
  next();
}

function rateLimiter({ windowMs = 60000, limit = 1200, maxKeys = 10000, now = Date.now } = {}) {
  const clients = new Map();
  let nextSweep = 0;
  return (req, res, next) => {
    const time = now();
    if (time >= nextSweep) {
      for (const [key, value] of clients) if (value.reset <= time) clients.delete(key);
      nextSweep = time + windowMs;
    }
    // Express defaults to trust proxy=false. Never trust arbitrary forwarding headers.
    const key = req.ip || req.socket.remoteAddress;
    let entry = clients.get(key);
    if (!entry || entry.reset <= time) {
      if (!entry && clients.size >= maxKeys) {
        res.setHeader('Retry-After', String(Math.ceil(windowMs / 1000)));
        return res.status(429).json({ message: 'Too many requests. Please try again shortly.' });
      }
      entry = { count: 0, reset: time + windowMs };
      clients.set(key, entry);
    }
    if (++entry.count > limit) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.reset - time) / 1000))));
      return res.status(429).json({ message: 'Too many requests. Please try again shortly.' });
    }
    next();
  };
}

function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  const status = error.type === 'entity.too.large' ? 413 :
    error.type === 'entity.parse.failed' || (typeof error.code === 'string' && error.code.startsWith('LIMIT_')) ? 400 :
    error.expose === true && error.status === 400 ? 400 : 500;
  res.status(status).json({ message: status === 413 ? 'Request body is too large.' :
    status === 400 ? (error.expose === true && !error.type ? error.message : 'Invalid request.') :
      'Unable to complete the request. Please try again.' });
}

module.exports = { validateRequest, validateId, securityHeaders, rateLimiter, errorHandler };
