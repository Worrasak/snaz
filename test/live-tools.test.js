const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const http = require('node:http');

const { summarizeSession, bestTimeSlots, findChanges } = require('../live-tools/lib/analytics');
const { createSchedule, dueReminders, runDueReminders, renderMessage, countdownText } = require('../live-tools/lib/reminders');
const { verifySignature, handleWebhookEvents, LineClient } = require('../live-tools/lib/line');
const { GraphClient } = require('../live-tools/lib/facebook');
const { pollLive } = require('../live-tools/lib/tracker');
const { Store } = require('../live-tools/lib/store');
const { createApp } = require('../live-tools/server');

const MIN = 60000;
const T0 = Date.parse('2026-12-04T13:00:00Z'); // Fri 20:00 Bangkok

function curve(points) {
  // points: [[minute, viewers]], sampled every 20 s with linear interpolation
  const out = [];
  const end = points.at(-1)[0];
  for (let s = 0; s <= end * 60; s += 20) {
    const m = s / 60;
    let i = 0;
    while (points[i + 1] && points[i + 1][0] <= m) i++;
    const [m0, v0] = points[i];
    const [m1, v1] = points[i + 1] || points[i];
    const v = m1 === m0 ? v0 : v0 + ((v1 - v0) * (m - m0)) / (m1 - m0);
    out.push({ t: T0 + s * 1000, v: Math.round(v), c: Math.round(m * 4) });
  }
  return out;
}

test('summary: peak, average, retention, comments', () => {
  const s = summarizeSession({ id: 'a', title: 'x', samples: curve([[0, 0], [10, 100], [30, 100], [40, 50]]) });
  assert.strictEqual(s.peak, 100);
  assert.strictEqual(s.durationMin, 40);
  assert.strictEqual(s.avgViewers, 81.3); // (500 + 2000 + 750) / 40
  assert.strictEqual(s.endRetention, 50);
  assert.strictEqual(s.commentsTotal, 160);
  assert.strictEqual(s.commentsPerMin, 4);
});

test('drop-off detection finds the sharp fall and ignores slow decay', () => {
  const samples = curve([[0, 100], [20, 100], [21, 60], [30, 60], [60, 45]]);
  const drops = findChanges(samples, 'drop');
  assert.strictEqual(drops.length, 1);
  assert.strictEqual(drops[0].minute, 21);
  assert.strictEqual(drops[0].from, 100);
  assert.strictEqual(drops[0].to, 60);
  assert.strictEqual(drops[0].pct, 40);
});

test('gain detection skips the ramp-up at the start', () => {
  const samples = curve([[0, 0], [3, 80], [15, 80], [16, 140], [30, 140]]);
  const gains = findChanges(samples, 'gain', { skipStartMs: 3 * MIN });
  assert.strictEqual(gains.length, 1);
  assert.strictEqual(gains[0].minute, 16);
});

test('best time slots group by Bangkok weekday/hour', () => {
  const mk = (t, peak) => summarizeSession({ id: String(t), samples: [{ t, v: peak / 2 }, { t: t + 30 * MIN, v: peak }] });
  const fri20 = T0;
  const sat12 = T0 + 16 * 60 * MIN; // Sat 12:00 Bangkok
  const r = bestTimeSlots([mk(fri20, 200), mk(fri20 + 7 * 1440 * MIN, 100), mk(sat12, 50)], 'Asia/Bangkok');
  assert.strictEqual(r.sessions, 3);
  assert.deepStrictEqual(r.top[0], { day: 4, hour: 20, count: 2, avgPeak: 150, avgViewers: 113 });
  assert.strictEqual(r.top[1].day, 5);
  assert.strictEqual(r.top[1].hour, 12);
});

test('schedule validation', () => {
  const now = T0;
  assert.throws(() => createSchedule({ title: '', startAt: '2026-12-05T13:00:00Z' }, now), /ชื่อ/);
  assert.throws(() => createSchedule({ title: 'x', startAt: '2026-12-01T00:00:00Z' }, now), /อนาคต/);
  assert.throws(() => createSchedule({ title: 'x', startAt: '2026-12-05T13:00:00Z', link: 'javascript:alert(1)' }, now), /https/);
  const s = createSchedule({ title: ' ไลฟ์ ', startAt: '2026-12-05T13:00:00Z', offsets: [10, 1440, 10, -5, 'x'] }, now);
  assert.strictEqual(s.title, 'ไลฟ์');
  assert.deepStrictEqual(s.offsets, [1440, 10]);
  assert.strictEqual(s.audience, 'subscribers');
});

test('due reminders: sends only the closest when several are due, skips stale ones', () => {
  const start = T0 + 30 * MIN;
  const s = { id: '1', title: 'x', startAt: new Date(start).toISOString(), offsets: [1440, 60, 10], sent: {} };
  // created 30 minutes before start: 1440 is stale, 60 is within grace, 10 not yet
  let r = dueReminders([s], T0);
  assert.deepStrictEqual(r.due.map((d) => d.offset), [60]);
  assert.deepStrictEqual(r.skipped.map((d) => d.offset), [1440]);
  // 25 min later both 60 (still in grace? no: 55 min late) and 10 are past; 10 wins
  r = dueReminders([s], T0 + 21 * MIN);
  assert.deepStrictEqual(r.due.map((d) => d.offset), [10]);
  assert.deepStrictEqual(r.skipped.map((d) => d.offset).sort(), [1440, 60]);
});

test('runDueReminders sends once and records results', async () => {
  const store = new Store(null);
  const s = createSchedule({ title: 'ลดราคา', startAt: new Date(T0 + 60 * MIN).toISOString(), link: 'https://fb.com/p', offsets: [60] }, T0 - MIN);
  store.data.schedules.push(s);
  const sent = [];
  const send = async (audience, text) => { sent.push({ audience, text }); return { recipients: 3 }; };
  await runDueReminders({ store, send, timezone: 'Asia/Bangkok', now: T0 });
  await runDueReminders({ store, send, timezone: 'Asia/Bangkok', now: T0 + MIN });
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].text, /อีก 1 ชั่วโมง ไลฟ์ "ลดราคา"/);
  assert.match(sent[0].text, /https:\/\/fb\.com\/p$/);
  assert.strictEqual(s.sent[60].recipients, 3);
});

test('message rendering', () => {
  const s = { title: 'A', startAt: '2026-12-05T13:00:00Z', link: '', message: 'อีก {countdown} {title} {time}' };
  assert.match(renderMessage(s, 90, 'Asia/Bangkok'), /^อีก 1 ชั่วโมง 30 นาที A .*20:00 น\.$/);
  assert.strictEqual(countdownText(2880), '2 วัน');
  assert.ok(!renderMessage({ ...s, message: '' }, 10).includes('{link}'));
});

test('LINE signature verification', () => {
  const body = Buffer.from('{"events":[]}');
  const sig = crypto.createHmac('sha256', 'secret').update(body).digest('base64');
  assert.ok(verifySignature(body, 'secret', sig));
  assert.ok(!verifySignature(body, 'other', sig));
  assert.ok(!verifySignature(body, 'secret', 'bm9wZQ=='));
  assert.ok(!verifySignature(body, '', sig));
});

test('webhook keeps subscribers in sync', async () => {
  const store = new Store(null);
  const replies = [];
  const client = { reply: async (token, messages) => replies.push([token, messages[0].text]) };
  const ev = (type, extra = {}) => ({ type, replyToken: 'r', source: { type: 'user', userId: 'U1' }, ...extra });
  await handleWebhookEvents([ev('follow')], store, client);
  assert.deepStrictEqual(store.optedInSubscriberIds(), ['U1']);
  await handleWebhookEvents([ev('message', { message: { type: 'text', text: ' หยุดแจ้งเตือน ' } })], store, client);
  assert.deepStrictEqual(store.optedInSubscriberIds(), []);
  await handleWebhookEvents([ev('message', { message: { type: 'text', text: 'รับแจ้งเตือน' } })], store, client);
  assert.deepStrictEqual(store.optedInSubscriberIds(), ['U1']);
  await handleWebhookEvents([ev('unfollow')], store, client);
  assert.deepStrictEqual(Object.keys(store.data.subscribers), []);
  assert.strictEqual(replies.length, 3);
  // group messages are ignored
  await handleWebhookEvents([{ type: 'follow', source: { type: 'group', groupId: 'G' } }], store, client);
  assert.deepStrictEqual(Object.keys(store.data.subscribers), []);
});

test('LINE multicast splits into batches of 500', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push([url, JSON.parse(opts.body).to.length]); return new Response('{}'); };
  const client = new LineClient({ token: 't', fetchImpl });
  await client.multicast(Array.from({ length: 1201 }, (_, i) => `U${i}`), [{ type: 'text', text: 'hi' }]);
  assert.deepStrictEqual(calls.map((c) => c[1]), [500, 500, 201]);
  assert.ok(calls[0][0].endsWith('/v2/bot/message/multicast'));
});

function fakeGraph(routes) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, params: Object.fromEntries(u.searchParams), auth: opts.headers.authorization });
    for (const [re, fn] of routes) {
      const m = re.exec(u.pathname);
      if (m) return new Response(JSON.stringify(fn(u, m)), { status: 200 });
    }
    return new Response(JSON.stringify({ error: { message: 'unknown', code: 100 } }), { status: 400 });
  };
  return { client: new GraphClient({ token: 'TOKEN', version: 'v24.0', fetchImpl }), calls };
}

test('tracker records samples while live and closes the session afterwards', async () => {
  let live = [{ id: 'L1', title: 'ไลฟ์', live_views: 42, permalink_url: '/page/videos/9/', broadcast_start_time: '2026-12-04T13:00:00+0000', video: { id: 'V1' } }];
  const { client, calls } = fakeGraph([
    [/\/live_videos$/, () => ({ data: live })],
    [/\/L1\/comments$/, () => ({ data: [], summary: { total_count: 7 } })],
    [/\/V1\/video_insights$/, (u) => (u.searchParams.get('metric') === 'total_video_views' ? { data: [{ values: [{ value: 900 }] }] } : { error: { message: 'bad metric' } })],
  ]);
  const store = new Store(null);
  await pollLive({ client, store, pageId: 'P', insightMetrics: ['total_video_views', 'retired_metric'], now: T0 });
  live = [{ ...live[0], live_views: 50 }];
  await pollLive({ client, store, pageId: 'P', now: T0 + 20000 });
  live = [];
  const r = await pollLive({ client, store, pageId: 'P', insightMetrics: ['total_video_views', 'retired_metric'], now: T0 + 40000 });

  const s = store.data.sessions.L1;
  assert.strictEqual(r.ended, 1);
  assert.strictEqual(s.status, 'ended');
  assert.strictEqual(s.permalink, 'https://www.facebook.com/page/videos/9/');
  assert.strictEqual(s.startedAt, T0);
  assert.deepStrictEqual(s.samples.map((x) => [x.v, x.c]), [[42, 7], [50, 7]]);
  assert.deepStrictEqual(s.insights, { total_video_views: 900 });
  assert.strictEqual(calls[0].params.broadcast_status, '["LIVE"]');
  assert.strictEqual(calls[0].auth, 'Bearer TOKEN');
  assert.ok(!calls[0].params.access_token, 'token should not be in the URL');
});

async function withServer(app, fn) {
  const server = http.createServer(app.handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base);
  } finally {
    server.close();
  }
}

const baseConfig = {
  demo: true,
  timezone: 'Asia/Bangkok',
  adminPassword: '',
  fb: { pageId: '', pollSeconds: 20, insightMetrics: [] },
  line: { token: '', secret: 'sec', adminUserId: '' },
};

test('server: demo dashboard, schedules and webhook', async () => {
  const store = new Store(null);
  const app = createApp({ config: baseConfig, store, now: () => T0 });
  await withServer(app, async (base) => {
    const status = await (await fetch(`${base}/api/status`)).json();
    assert.strictEqual(status.demo, true);

    const sessions = await (await fetch(`${base}/api/sessions`)).json();
    assert.ok(sessions.length >= 10);
    assert.ok(sessions.every((s) => s.demo && s.peak > 0));
    const detail = await (await fetch(`${base}/api/sessions/${sessions[0].id}`)).json();
    assert.ok(detail.samples.length > 100);

    const best = await (await fetch(`${base}/api/best-times`)).json();
    assert.ok([19, 20, 21].includes(best.top[0].hour), `best hour ${best.top[0].hour}`);

    const bad = await fetch(`${base}/api/schedules`, { method: 'POST', body: JSON.stringify({ title: '' }) });
    assert.strictEqual(bad.status, 400);
    const created = await (await fetch(`${base}/api/schedules`, {
      method: 'POST',
      body: JSON.stringify({ title: 'ไลฟ์ศุกร์', startAt: new Date(T0 + 50 * MIN).toISOString(), offsets: [60, 10] }),
    })).json();
    const preview = await (await fetch(`${base}/api/schedules/${created.id}/test`, { method: 'POST', body: '{}' })).json();
    assert.strictEqual(preview.sent, false);
    assert.match(preview.text, /ไลฟ์ศุกร์/);

    await app.reminderTick();
    assert.strictEqual(store.data.schedules[0].sent[60].dryRun, true);

    const body = JSON.stringify({ events: [{ type: 'follow', source: { type: 'user', userId: 'U9' } }] });
    const unsigned = await fetch(`${base}/webhook/line`, { method: 'POST', body });
    assert.strictEqual(unsigned.status, 401);
    const sig = crypto.createHmac('sha256', 'sec').update(body).digest('base64');
    const signed = await fetch(`${base}/webhook/line`, { method: 'POST', body, headers: { 'x-line-signature': sig } });
    assert.strictEqual(signed.status, 200);
    assert.deepStrictEqual(store.optedInSubscriberIds(), ['U9']);

    const del = await fetch(`${base}/api/schedules/${created.id}`, { method: 'DELETE' });
    assert.strictEqual(del.status, 200);
    assert.deepStrictEqual(await (await fetch(`${base}/api/schedules`)).json(), []);

    assert.strictEqual((await fetch(`${base}/../server.js`)).status, 404);
    assert.strictEqual((await fetch(`${base}/`)).status, 200);
  });
});

test('server: admin password protects everything except the LINE webhook', async () => {
  const app = createApp({ config: { ...baseConfig, adminPassword: 'pw' }, store: new Store(null), now: () => T0 });
  await withServer(app, async (base) => {
    assert.strictEqual((await fetch(`${base}/api/status`)).status, 401);
    const ok = await fetch(`${base}/api/status`, { headers: { authorization: `Basic ${Buffer.from('admin:pw').toString('base64')}` } });
    assert.strictEqual(ok.status, 200);
    const body = '{"events":[]}';
    const sig = crypto.createHmac('sha256', 'sec').update(body).digest('base64');
    assert.strictEqual((await fetch(`${base}/webhook/line`, { method: 'POST', body, headers: { 'x-line-signature': sig } })).status, 200);
  });
});
