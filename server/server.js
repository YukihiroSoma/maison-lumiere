/* ============================================================
   MAISON LUMIÈRE — сервер
   Ноль зависимостей: только стандартная библиотека Node.js.

   Запуск:  node server/server.js   (или npm start)
   Адрес:   http://127.0.0.1:3000   (по умолчанию только localhost)

   Переменные окружения:
     PORT=3000              порт
     HOST=127.0.0.1         интерфейс (по умолчанию только локальный)
     ADMIN_TOKEN=secret     токен для GET /api/reservations (заголовок x-admin-token)
     DATA_DIR=...           каталог хранения заявок (по умолчанию ../data)

   API:
     POST /api/reserve       — создать бронь (лимит 5 запросов/мин с IP)
     GET  /api/reservations  — количество заявок; полный список только с токеном
     GET  /api/health        — статус сервера
   ============================================================ */

'use strict';

const http     = require('http');
const fs       = require('fs');
const path     = require('path');
const crypto   = require('crypto');
const zlib     = require('zlib');

const PORT        = Number(process.env.PORT) || 3000;
const HOST        = process.env.HOST || '127.0.0.1';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const RESTAURANT_TZ = process.env.RESTAURANT_TZ || 'Europe/Moscow';

const ROOT      = path.resolve(__dirname, '..');
const DATA_DIR  = process.env.DATA_DIR || path.join(ROOT, 'data');
const DATA_FILE = path.join(DATA_DIR, 'reservations.json');
const MAX_BODY  = 10 * 1024;                 // 10 КБ на тело запроса
const MAX_FILE  = 5 * 1024 * 1024;           // потолок размера хранилища заявок

// Каталоги и файлы, которые статикой не отдаются никогда
const DENIED_DIRS   = new Set(['data', 'server', 'node_modules', '.git', '.github']);
const ALLOWED_EXT   = new Set([
  '.html', '.css', '.js', '.mjs', '.webmanifest',
  '.svg', '.png', '.jpg', '.jpeg', '.webp', '.avif', '.ico',
  '.txt', '.xml', '.json', '.woff', '.woff2'
]);
const COMPRESSIBLE  = new Set([
  '.html', '.css', '.js', '.mjs', '.json', '.svg', '.txt', '.xml', '.webmanifest'
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'text/javascript; charset=utf-8',
  '.mjs':  'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg':  'image/svg+xml',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico':  'image/x-icon',
  '.txt':  'text/plain; charset=utf-8',
  '.xml':  'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2':'font/woff2'
};

/* ---------- Заголовки безопасности ---------- */

function applySecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self'",                                       // JSON-LD — data-block, CSP не подчиняется
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' data: https://images.unsplash.com",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'"
  ].join('; '));
}

function sendJson(res, status, payload, extraHeaders = {}) {
  applySecurityHeaders(res);
  const data = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(data);
}

/* ---------- Дата «сегодня» в часовом поясе ресторана ---------- */

function todayIso() {
  // en-CA форматирует ровно как YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone: RESTAURANT_TZ }).format(new Date());
}

/* ---------- Хранилище броней ----------
   Записи сериализуются через promise-цепочку (мьютекс): параллельные POST
   не могут перемешать чтение и запись в рамках одного процесса.
   Для нескольких воркеров используйте один процесс на файл данных. */

let writeChain = Promise.resolve();
function withLock(fn) {
  const run = writeChain.then(fn, fn);
  writeChain = run.catch(() => {});
  return run;
}

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, '[]', 'utf8');
}

function readReservations() {
  ensureDataFile();
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeReservation(record) {
  return withLock(() => {
    const list = readReservations();
    if (Buffer.byteLength(JSON.stringify(list)) > MAX_FILE) {
      throw Object.assign(new Error('Хранилище переполнено'), { status: 507 });
    }
    list.push(record);
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, DATA_FILE);
    return record;
  });
}

/* ---------- Rate limiting и дедупликация ---------- */

const postHits = new Map();          // ip -> [timestamp, ...]
const RATE_LIMIT = 5;
const RATE_WINDOW = 60 * 1000;

function allowPost(ip) {
  const now = Date.now();
  const arr = (postHits.get(ip) || []).filter(ts => now - ts < RATE_WINDOW);
  if (arr.length >= RATE_LIMIT) {
    postHits.set(ip, arr);
    return false;
  }
  arr.push(now);
  postHits.set(ip, arr);
  return true;
}

const recentBookings = new Map();    // hash(phone|date|time) -> timestamp
const DEDUP_WINDOW = 10 * 60 * 1000;

function isDuplicate(key) {
  const now = Date.now();
  const ts = recentBookings.get(key);
  return Boolean(ts && now - ts < DEDUP_WINDOW);
}

function markBooking(key) {
  const now = Date.now();
  recentBookings.set(key, now);
}

// Периодическая чистка rate-limit и дедуп-карт (без неё — медленная утечка)
const janitor = setInterval(() => {
  const now = Date.now();
  for (const [ip, arr] of postHits) {
    const fresh = arr.filter(ts => now - ts < RATE_WINDOW);
    if (fresh.length) postHits.set(ip, fresh); else postHits.delete(ip);
  }
  for (const [k, ts] of recentBookings) {
    if (now - ts > DEDUP_WINDOW) recentBookings.delete(k);
  }
}, 60 * 1000);
janitor.unref();

// Дата должна существовать в календаре и не быть понедельником (выходной)
function validateCalendarDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Укажите дату визита';
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return 'Такой даты не существует';
  }
  if (dt.getUTCDay() === 1) return 'Понедельник — выходной';
  return null;
}

/* ---------- Валидация брони ---------- */

function maskName(name) {
  return name.length <= 2 ? name[0] + '*' : name[0] + '*'.repeat(Math.min(name.length - 2, 5)) + name.slice(-1);
}

function validateBooking(body) {
  const errors = {};

  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) {
    errors.name = 'Имя должно быть от 2 до 80 символов';
  }

  const phoneRaw = String(body.phone || '').trim();
  const digits = phoneRaw.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) {
    errors.phone = 'Телефон должен содержать от 10 до 15 цифр';
  }

  const date = String(body.date || '').trim();
  const today = todayIso();
  let dateError = validateCalendarDate(date);
  if (!dateError && date < today) dateError = 'Дата не может быть в прошлом';
  if (dateError) errors.date = dateError;

  const time = String(body.time || '').trim();
  let timeOk = /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  if (timeOk) {
    const [h, m] = time.split(':').map(Number);
    const mins = h * 60 + m;
    if (mins < 12 * 60 || mins > 23 * 60 + 30) timeOk = false; // Вт–Вс 12:00–23:30
  }
  if (!timeOk) errors.time = 'Время: с 12:00 до 23:30';

  // Принимаем и «5», и «5+» (значение селекта из формы)
  const guestsRaw = String(body.guests || '').trim();
  const guestsMatch = /^(\d{1,3})\+?$/.exec(guestsRaw);
  const guestsNum = guestsMatch ? parseInt(guestsMatch[1], 10) : NaN;
  if (!Number.isInteger(guestsNum) || guestsNum < 1 || guestsNum > 40) {
    errors.guests = 'Гостей: от 1 до 40';
  }

  const comment = String(body.comment || '').trim();
  if (comment.length > 500) errors.comment = 'Комментарий — до 500 символов';

  const ok = Object.keys(errors).length === 0;
  return {
    ok,
    errors,
    clean: ok ? {
      name,
      phone: phoneRaw,
      date,
      time,
      guests: guestsNum,
      comment
    } : null
  };
}

/* ---------- Чтение тела запроса ---------- */

function readBody(req, res) {
  return new Promise((resolve, reject) => {
    // Ранний отсев по заявленному Content-Length
    const declared = parseInt(req.headers['content-length'] || '0', 10);
    if (declared > MAX_BODY) {
      reject(Object.assign(new Error('Payload too large'), { status: 413 }));
      req.resume(); // дренируем вход
      return;
    }

    let size = 0;
    const chunks = [];

    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        // Дренируем соединение, чтобы успеть отправить 413, а не рвать сокет
        req.removeAllListeners('data');
        req.pause();
        req.resume();
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');

      // Фолбэк для формы без JS: application/x-www-form-urlencoded
      const ctype = String(req.headers['content-type'] || '');
      if (ctype.includes('application/x-www-form-urlencoded')) {
        try {
          const obj = {};
          for (const [k, v] of new URLSearchParams(raw)) obj[k] = v;
          resolve(obj);
        } catch (_) {
          reject(Object.assign(new Error('Invalid form data'), { status: 400 }));
        }
        return;
      }

      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });

    req.on('error', () => reject(Object.assign(new Error('Network error'), { status: 400 })));
  });
}

/* ---------- API ---------- */

async function handleApi(req, res, pathname) {
  // Известные пути при неверном методе — 405 с Allow
  const knownRoutes = {
    '/api/health': 'GET',
    '/api/reserve': 'POST',
    '/api/reservations': 'GET'
  };
  const allowedMethod = knownRoutes[pathname];
  if (allowedMethod && req.method !== allowedMethod) {
    return sendJson(res, 405, { ok: false, error: 'Метод не поддерживается' }, { Allow: allowedMethod });
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
  }

  if (req.method === 'POST' && pathname === '/api/reserve') {
    const ctype = String(req.headers['content-type'] || '');
    const acceptable = ctype.includes('application/json') || ctype.includes('application/x-www-form-urlencoded');
    if (!acceptable) {
      return sendJson(res, 415, { ok: false, error: 'Ожидается application/json' });
    }

    const ip = req.socket.remoteAddress || 'unknown';
    if (!allowPost(ip)) {
      return sendJson(res, 429, { ok: false, error: 'Слишком много заявок. Попробуйте через минуту.' },
        { 'Retry-After': '60' });
    }

    let body;
    try {
      body = await readBody(req);
    } catch (err) {
      return sendJson(res, err.status || 400, { ok: false, error: err.message });
    }

    const { ok, errors, clean } = validateBooking(body);
    if (!ok) {
      return sendJson(res, 422, { ok: false, error: 'Проверьте поля формы', fields: errors });
    }

    const dedupKey = crypto.createHash('sha256')
      .update(clean.phone.replace(/\D/g, '') + '|' + clean.date + '|' + clean.time)
      .digest('hex').slice(0, 24);

    const record = {
      id: crypto.randomUUID(),
      ...clean,
      status: 'new',
      createdAt: new Date().toISOString()
    };

    // Атомарно: проверка дедупа + запись + метка — в одном локе (без гонки)
    try {
      await withLock(() => {
        if (isDuplicate(dedupKey)) {
          throw Object.assign(new Error('Такая заявка уже принята'), { status: 409 });
        }
        const list = readReservations();
        if (Buffer.byteLength(JSON.stringify(list)) > MAX_FILE) {
          throw Object.assign(new Error('Хранилище переполнено'), { status: 507 });
        }
        list.push(record);
        const tmp = DATA_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
        fs.renameSync(tmp, DATA_FILE);
        markBooking(dedupKey);
      });
    } catch (err) {
      console.error('[reserve] write failed:', err.message);
      return sendJson(res, err.status || 500, { ok: false, error: 'Не удалось сохранить заявку' });
    }

    // Без персональных данных в логах
    console.log(`[reserve] ${record.date} ${record.time} · ${maskName(record.name)} · ${record.guests} гост. · id=${record.id}`);
    return sendJson(res, 201, { ok: true, id: record.id });
  }

  if (req.method === 'GET' && pathname === '/api/reservations') {
    const provided = String(req.headers['x-admin-token'] || '');
    // Сравнение в постоянном времени: хэшируем обе стороны до одинаковой длины
    const authorized = ADMIN_TOKEN && (() => {
      const a = crypto.createHash('sha256').update(provided).digest();
      const b = crypto.createHash('sha256').update(ADMIN_TOKEN).digest();
      return crypto.timingSafeEqual(a, b);
    })();

    if (!authorized) {
      // Публично — только счётчик, никаких персональных данных
      return sendJson(res, 200, { ok: true, count: readReservations().length });
    }
    const items = readReservations();
    // Авторизованному администратору нужны реальные телефоны для перезвона;
    // защита эндпоинта — сам токен.
    return sendJson(res, 200, { ok: true, count: items.length, items });
  }

  return sendJson(res, 404, { ok: false, error: 'Неизвестный эндпоинт' });
}

/* ---------- Статика ---------- */

let notFoundTemplate = null;
function serve404(req, res) {
  applySecurityHeaders(res);
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  if (notFoundTemplate !== null) { res.end(notFoundTemplate); return; }
  fs.readFile(path.join(ROOT, '404.html'), 'utf8', (err, data) => {
    notFoundTemplate = err ? null : data;
    res.end(notFoundTemplate ||
      '<!DOCTYPE html><html lang="ru"><meta charset="utf-8"><title>404</title>' +
      '<body style="font-family:system-ui;background:#0b0a08;color:#f2ead9;display:grid;place-items:center;height:100vh;margin:0">' +
      '<div style="text-align:center"><h1>404 — страница не найдена</h1>' +
      '<p><a href="/" style="color:#c8a45d">На главную</a></p></div>');
  });
}

function serveStatic(req, res, rawPathname) {
  // /index.html → 301 на каноничный /
  if (rawPathname === '/index.html') {
    applySecurityHeaders(res);
    res.writeHead(301, { Location: '/' });
    res.end();
    return;
  }

  let urlPath;
  try {
    urlPath = decodeURIComponent(rawPathname);
  } catch (_) {
    applySecurityHeaders(res);
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (urlPath.endsWith('/')) urlPath += 'index.html';

  // Защита от path traversal через относительный путь
  const filePath = path.normalize(path.join(ROOT, urlPath));
  const rel = path.relative(ROOT, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    applySecurityHeaders(res);
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  // Denylist: служебные каталоги, точечные файлы, временные файлы
  const segments = rel.split(path.sep);
  if (segments.some(seg => DENIED_DIRS.has(seg) || seg.startsWith('.')) ||
      segments.some(seg => seg.endsWith('.tmp'))) {
    serve404(req, res);
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    serve404(req, res);
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      serve404(req, res);
      return;
    }

    const type = MIME[ext] || 'application/octet-stream';

    const isHtml   = ext === '.html';
    const isPublic = ['.css', '.js', '.mjs', '.png', '.jpg', '.jpeg', '.webp', '.avif', '.svg', '.ico', '.woff', '.woff2'].includes(ext);
    const cacheControl = isHtml ? 'no-cache'
      : isPublic ? 'public, max-age=604800'
      : 'max-age=3600';

    // ETag из размера и mtime; If-None-Match понимает списки и префикс W/
    const etag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
    const inm = String(req.headers['if-none-match'] || '');
    const clientTags = inm.split(',').map(s => s.trim().replace(/^W\//, ''));
    if (inm && clientTags.includes(etag)) {
      applySecurityHeaders(res);
      res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl, Vary: 'Accept-Encoding' });
      res.end();
      return;
    }

    applySecurityHeaders(res);

    const baseHeaders = {
      'Content-Type': type,
      ETag: etag,
      'Cache-Control': cacheControl,
      Vary: 'Accept-Encoding'
    };

    // HEAD — только заголовки
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size });
      res.end();
      return;
    }

    // Gzip для текстовых типов
    const acceptsGzip = String(req.headers['accept-encoding'] || '').includes('gzip');
    if (acceptsGzip && COMPRESSIBLE.has(ext) && stat.size > 1024) {
      res.writeHead(200, { ...baseHeaders, 'Content-Encoding': 'gzip' });
      const stream = fs.createReadStream(filePath);
      stream.on('error', e => { console.error('[static] read:', e.message); if (!res.headersSent) res.writeHead(500); res.destroy(); });
      stream.pipe(zlib.createGzip({ level: 6 })).pipe(res);
      return;
    }

    res.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size });
    const stream = fs.createReadStream(filePath);
    stream.on('error', e => { console.error('[static] read:', e.message); if (!res.headersSent) res.writeHead(500); res.destroy(); });
    stream.pipe(res);
  });
}

/* ---------- Сервер ---------- */

ensureDataFile();

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch (_) {
    applySecurityHeaders(res);
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Bad Request'); return;
  }
  const pathname = url.pathname;

  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname).catch(err => {
      console.error('[api] unexpected:', err.message);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Внутренняя ошибка' });
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    applySecurityHeaders(res);
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  serveStatic(req, res, pathname);
});

// Мягкая остановка: перестаём принимать соединения, ждём активные
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log(`\n[${sig}] останавливаюсь...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  Maison Lumière · сервер запущен');
  console.log(`  ➜  http://${HOST}:${PORT}`);
  console.log(`  ➜  API:  POST /api/reserve · GET /api/reservations${ADMIN_TOKEN ? ' (нужен x-admin-token)' : ' (публично только count)'}`);
  console.log('');
});
