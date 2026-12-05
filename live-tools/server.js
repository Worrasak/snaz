#!/usr/bin/env node
// Live Tools: live-stream analytics dashboard + LINE reminders before going live.
// Usage: node live-tools/server.js   (reads live-tools/.env if present)

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { loadConfig } = require('./lib/config');
const { Store } = require('./lib/store');
const { GraphClient } = require('./lib/facebook');
const { pollLive, importPastLives, listScheduledLives } = require('./lib/tracker');
const { summarizeSession, bestTimeSlots } = require('./lib/analytics');
const { createSchedule, runDueReminders, renderMessage } = require('./lib/reminders');
const { LineClient, verifySignature, handleWebhookEvents } = require('./lib/line');
const { demoSessions } = require('./lib/demo');

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw Object.assign(new Error('JSON ไม่ถูกต้อง'), { status: 400 });
  }
}

function passwordOk(header, password) {
  const m = /^Basic (.+)$/.exec(header || '');
  if (!m) return false;
  const given = Buffer.from(m[1], 'base64').toString('utf8').split(':').slice(1).join(':');
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(password).digest();
  return crypto.timingSafeEqual(a, b);
}

function createApp({ config, store, fbClient = null, lineClient = null, now = () => Date.now() }) {
  const state = { lastPoll: null, pollError: null, polling: false, remindersRunning: false };
  const demo = config.demo ? demoSessions(now()) : [];

  function allSessions() {
    return [...Object.values(store.data.sessions), ...demo];
  }

  async function sendToAudience(audience, text) {
    const messages = [{ type: 'text', text }];
    const ids = store.optedInSubscriberIds();
    if (!lineClient) return { dryRun: true, recipients: audience === 'all' ? null : ids.length };
    if (audience === 'all') {
      await lineClient.broadcast(messages);
      return { recipients: null };
    }
    if (!ids.length) return { recipients: 0 };
    await lineClient.multicast(ids, messages);
    return { recipients: ids.length };
  }

  async function pollTick() {
    if (!fbClient || state.polling) return;
    state.polling = true;
    try {
      const r = await pollLive({ client: fbClient, store, pageId: config.fb.pageId, insightMetrics: config.fb.insightMetrics, now: now() });
      state.lastPoll = { t: now(), ...r };
      state.pollError = null;
    } catch (err) {
      state.pollError = { t: now(), message: err.message };
    } finally {
      state.polling = false;
    }
  }

  async function reminderTick() {
    if (state.remindersRunning) return;
    state.remindersRunning = true;
    try {
      await runDueReminders({ store, send: sendToAudience, timezone: config.timezone, now: now() });
    } finally {
      state.remindersRunning = false;
    }
  }

  function requireFb() {
    if (!fbClient) throw Object.assign(new Error('ยังไม่ได้ตั้งค่า FB_PAGE_ID / FB_PAGE_TOKEN'), { status: 400 });
  }

  const routes = {
    'GET /api/status': () => ({
      demo: config.demo,
      fbConfigured: !!fbClient,
      lineConfigured: !!lineClient,
      lineWebhookReady: !!config.line.secret,
      testRecipient: !!config.line.adminUserId,
      pageId: config.fb.pageId || null,
      timezone: config.timezone,
      pollSeconds: config.fb.pollSeconds,
      lastPoll: state.lastPoll,
      pollError: state.pollError,
      subscribers: {
        total: Object.keys(store.data.subscribers).length,
        optedIn: store.optedInSubscriberIds().length,
      },
    }),
    'GET /api/sessions': () =>
      allSessions()
        .map(summarizeSession)
        .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)),
    'GET /api/best-times': () => bestTimeSlots(allSessions().map(summarizeSession), config.timezone),
    'POST /api/fb/poll': async () => {
      requireFb();
      await pollTick();
      if (state.pollError) throw Object.assign(new Error(state.pollError.message), { status: 502 });
      return state.lastPoll;
    },
    'POST /api/fb/import': async () => {
      requireFb();
      return importPastLives({ client: fbClient, store, pageId: config.fb.pageId, insightMetrics: config.fb.insightMetrics });
    },
    'GET /api/fb/scheduled': async () => {
      requireFb();
      return listScheduledLives({ client: fbClient, pageId: config.fb.pageId });
    },
    'GET /api/schedules': () =>
      store.data.schedules
        .filter((s) => !s.cancelled)
        .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt)),
    'POST /api/schedules': async (req) => {
      const input = await readJson(req);
      let schedule;
      try {
        schedule = createSchedule(input, now());
      } catch (err) {
        throw Object.assign(err, { status: 400 });
      }
      store.data.schedules.push(schedule);
      store.addLog('schedule', `ตั้งเวลาไลฟ์ "${schedule.title}"`);
      store.save();
      return schedule;
    },
    'GET /api/log': () => store.data.log.slice(0, 100),
  };

  async function route(req, url) {
    const key = `${req.method} ${url.pathname}`;
    if (routes[key]) return routes[key](req, url);

    let m = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname);
    if (m && req.method === 'GET') {
      const id = decodeURIComponent(m[1]);
      const s = allSessions().find((x) => x.id === id);
      if (!s) throw Object.assign(new Error('ไม่พบไลฟ์นี้'), { status: 404 });
      return { ...summarizeSession(s), samples: s.samples || [] };
    }

    m = /^\/api\/schedules\/([^/]+)(\/test)?$/.exec(url.pathname);
    if (m) {
      const schedule = store.data.schedules.find((s) => s.id === m[1] && !s.cancelled);
      if (!schedule) throw Object.assign(new Error('ไม่พบรายการนี้'), { status: 404 });
      if (!m[2] && req.method === 'DELETE') {
        schedule.cancelled = true;
        store.addLog('schedule', `ยกเลิกแจ้งเตือน "${schedule.title}"`);
        store.save();
        return { ok: true };
      }
      if (m[2] && req.method === 'POST') {
        const { offset } = await readJson(req);
        const off = Number.isInteger(offset) ? offset : schedule.offsets[0];
        const text = renderMessage(schedule, off, config.timezone);
        if (!lineClient || !config.line.adminUserId) return { text, sent: false };
        await lineClient.push(config.line.adminUserId, [{ type: 'text', text: `[ทดสอบ]\n${text}` }]);
        return { text, sent: true };
      }
    }
    return undefined;
  }

  async function handleLineWebhook(req, res) {
    const raw = await readBody(req);
    if (!verifySignature(raw, config.line.secret, req.headers['x-line-signature'])) {
      res.writeHead(401).end();
      return;
    }
    let body;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      res.writeHead(400).end();
      return;
    }
    await handleWebhookEvents(body.events, store, lineClient, now());
    sendJson(res, 200, { ok: true });
  }

  function serveStatic(url, res) {
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/webhook/line' && req.method === 'POST') return await handleLineWebhook(req, res);

      if (config.adminPassword && !passwordOk(req.headers.authorization, config.adminPassword)) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="live-tools", charset="UTF-8"' }).end();
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        const result = await route(req, url);
        if (result === undefined) return sendJson(res, 404, { error: 'not found' });
        return sendJson(res, 200, result);
      }
      if (req.method === 'GET') return serveStatic(url, res);
      res.writeHead(405).end();
    } catch (err) {
      sendJson(res, err.status || 500, { error: err.message });
    }
  }

  return { handle, pollTick, reminderTick, state };
}

function start() {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const config = loadConfig();
  const store = new Store(config.dataFile);
  const fbClient = config.fb.token && config.fb.pageId
    ? new GraphClient({ token: config.fb.token, version: config.fb.version })
    : null;
  const lineClient = config.line.token ? new LineClient({ token: config.line.token }) : null;
  const app = createApp({ config, store, fbClient, lineClient });

  const server = http.createServer(app.handle);
  server.listen(config.port, config.host, () => {
    console.log(`Live Tools: http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
    if (config.demo) console.log('• ยังไม่ได้เชื่อม Facebook: แดชบอร์ดแสดงข้อมูลตัวอย่าง');
    if (!lineClient) console.log('• ยังไม่ได้ตั้งค่า LINE: การแจ้งเตือนจะเป็นโหมดทดลอง (ไม่ส่งจริง)');
    if (!['127.0.0.1', 'localhost'].includes(config.host) && !config.adminPassword) {
      console.warn('⚠️  เปิดให้เครื่องอื่นเข้าถึงได้แต่ยังไม่ได้ตั้ง ADMIN_PASSWORD');
    }
  });

  if (fbClient) {
    app.pollTick();
    setInterval(app.pollTick, config.fb.pollSeconds * 1000);
  }
  setInterval(app.reminderTick, 30 * 1000);
  app.reminderTick();
}

if (require.main === module) start();

module.exports = { createApp };
