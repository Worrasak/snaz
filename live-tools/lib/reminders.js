const crypto = require('node:crypto');

const DEFAULT_OFFSETS = [1440, 60, 10];
const MAX_OFFSET = 7 * 1440;
const GRACE_MIN = 30;

const DEFAULT_TEMPLATES = {
  1440: '📣 พรุ่งนี้ {time} เจอกันในไลฟ์ "{title}"\n{link}',
  60: '⏰ อีก 1 ชั่วโมง ไลฟ์ "{title}" จะเริ่มแล้ว ({time})\n{link}',
  10: '🔴 อีก 10 นาทีเริ่มไลฟ์ "{title}" เข้ามารอกันได้เลย\n{link}',
  0: '🔴 ไลฟ์ "{title}" เริ่มแล้ว กดเข้าดูได้เลย\n{link}',
};
const GENERIC_TEMPLATE = '🔔 อีก {countdown} ไลฟ์ "{title}" จะเริ่ม ({time})\n{link}';

function countdownText(minutes) {
  if (minutes <= 0) return 'ไม่กี่วินาที';
  if (minutes % 1440 === 0) return `${minutes / 1440} วัน`;
  if (minutes % 60 === 0) return `${minutes / 60} ชั่วโมง`;
  if (minutes > 60) return `${Math.floor(minutes / 60)} ชั่วโมง ${minutes % 60} นาที`;
  return `${minutes} นาที`;
}

function formatTime(iso, timezone) {
  const text = new Intl.DateTimeFormat('th-TH', {
    timeZone: timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
  return `${text} น.`;
}

function renderMessage(schedule, offset, timezone = 'Asia/Bangkok') {
  const template = schedule.message || DEFAULT_TEMPLATES[offset] || GENERIC_TEMPLATE;
  const values = {
    title: schedule.title,
    time: formatTime(schedule.startAt, timezone),
    link: schedule.link || '',
    countdown: countdownText(offset),
  };
  return template
    .replace(/\{(title|time|link|countdown)\}/g, (_, k) => values[k])
    .replace(/\n+$/, '')
    .trim();
}

function createSchedule(input, now = Date.now()) {
  const title = String(input.title || '').trim();
  if (!title) throw new Error('กรุณาใส่ชื่อไลฟ์');
  if (title.length > 120) throw new Error('ชื่อไลฟ์ยาวเกิน 120 ตัวอักษร');

  const start = Date.parse(input.startAt);
  if (!Number.isFinite(start)) throw new Error('เวลาเริ่มไลฟ์ไม่ถูกต้อง');
  if (start <= now) throw new Error('เวลาเริ่มไลฟ์ต้องอยู่ในอนาคต');

  const link = String(input.link || '').trim();
  if (link && !/^https:\/\/\S+$/i.test(link)) throw new Error('ลิงก์ต้องขึ้นต้นด้วย https://');

  const rawOffsets = Array.isArray(input.offsets) && input.offsets.length ? input.offsets : DEFAULT_OFFSETS;
  const offsets = [...new Set(rawOffsets.map(Number))]
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= MAX_OFFSET)
    .sort((a, b) => b - a);
  if (!offsets.length) throw new Error('ต้องเลือกเวลาแจ้งเตือนอย่างน้อย 1 ช่วง');

  const message = String(input.message || '').trim();
  if (message.length > 1000) throw new Error('ข้อความยาวเกิน 1000 ตัวอักษร');

  const audience = input.audience === 'all' ? 'all' : 'subscribers';

  return {
    id: crypto.randomUUID(),
    title,
    startAt: new Date(start).toISOString(),
    link,
    offsets,
    message,
    audience,
    createdAt: new Date(now).toISOString(),
    sent: {},
  };
}

// Reminders whose time has come. If several are due for one schedule (e.g. it was created
// late), only the closest to start time is sent and the older ones are marked skipped.
function dueReminders(schedules, now = Date.now(), graceMin = GRACE_MIN) {
  const due = [];
  const skipped = [];
  for (const s of schedules) {
    if (s.cancelled) continue;
    const start = Date.parse(s.startAt);
    const ready = [];
    for (const offset of s.offsets) {
      if (s.sent?.[offset]) continue;
      const at = start - offset * 60000;
      if (now < at) continue;
      if (now - at <= graceMin * 60000) ready.push(offset);
      else skipped.push({ schedule: s, offset });
    }
    if (!ready.length) continue;
    ready.sort((a, b) => a - b);
    due.push({ schedule: s, offset: ready[0] });
    for (const offset of ready.slice(1)) skipped.push({ schedule: s, offset });
  }
  return { due, skipped };
}

// send(audience, text) -> { recipients?, dryRun?, skipped? }
async function runDueReminders({ store, send, timezone, now = Date.now() }) {
  const { due, skipped } = dueReminders(store.data.schedules, now);
  for (const { schedule, offset } of skipped) {
    schedule.sent[offset] = { t: now, ok: false, skipped: true };
  }
  const results = [];
  for (const { schedule, offset } of due) {
    const text = renderMessage(schedule, offset, timezone);
    try {
      const r = (await send(schedule.audience, text)) || {};
      schedule.sent[offset] = { t: now, ok: true, ...r };
      const who = r.dryRun ? 'ทดลอง (ยังไม่ได้ตั้งค่า LINE)' : r.recipients == null ? 'เพื่อนทุกคน' : `${r.recipients} คน`;
      store.addLog('reminder', `ส่งแจ้งเตือน "${schedule.title}" ล่วงหน้า ${countdownText(offset)} → ${who}`);
      results.push({ id: schedule.id, offset, ok: true });
    } catch (err) {
      schedule.sent[offset] = { t: now, ok: false, error: err.message };
      store.addLog('error', `ส่งแจ้งเตือน "${schedule.title}" ไม่สำเร็จ: ${err.message}`);
      results.push({ id: schedule.id, offset, ok: false, error: err.message });
    }
  }
  if (due.length || skipped.length) store.save();
  return results;
}

module.exports = {
  DEFAULT_OFFSETS,
  createSchedule,
  dueReminders,
  runDueReminders,
  renderMessage,
  countdownText,
};
