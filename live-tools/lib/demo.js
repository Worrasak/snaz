// Sample sessions so the dashboard can be explored before connecting a real Page.

function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TITLES = [
  'ไลฟ์ขายเสื้อผ้า ล็อตใหม่เข้าแล้ว', 'เปิดกล่องสินค้าใหม่', 'ไลฟ์ลดราคาสิ้นเดือน',
  'รีวิวสกินแคร์ตัวขายดี', 'ไลฟ์แจกโค้ดส่วนลด', 'ตอบคำถามลูกค้า + โปรพิเศษ',
];
// [days ago, local start hour (UTC+7)]
const SLOTS = [
  [2, 20], [4, 13], [5, 20], [7, 21], [9, 12], [11, 20], [12, 19],
  [14, 20], [16, 13], [18, 21], [19, 20], [21, 10], [23, 20], [25, 19],
];

function hourFactor(h) {
  if (h >= 19 && h <= 21) return 1;
  if (h >= 12 && h <= 13) return 0.55;
  return 0.3;
}

function demoSessions(now = Date.now()) {
  const rand = rng(42);
  const today = new Date(now);
  return SLOTS.map(([daysAgo, hour], idx) => {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - daysAgo, hour - 7, 0));
    const start = d.getTime();
    const durationMin = 45 + Math.floor(rand() * 75);
    const peakTarget = Math.round((140 + rand() * 160) * hourFactor(hour)) + 15;
    const dips = [0.3 + rand() * 0.2, 0.65 + rand() * 0.2].map((x) => x * durationMin);
    const samples = [];
    let comments = 0;
    for (let s = 0; s <= durationMin * 60; s += 20) {
      const m = s / 60;
      const p = m / durationMin;
      let v = m < 8 ? (m / 8) * 0.75 : 0.75 + 0.25 * Math.sin(Math.min(p / 0.45, 1) * Math.PI / 2);
      if (p > 0.5) v *= 1 - (p - 0.5) * 0.6;
      for (const dip of dips) if (m > dip && m < dip + 6) v *= 0.7 + ((m - dip) / 6) * 0.2;
      if (m >= dips[1] + 6) v *= 0.9;
      v *= 0.96 + rand() * 0.08;
      const viewers = Math.max(0, Math.round(v * peakTarget));
      comments += (viewers * 0.05 * 20) / 60 * (0.5 + rand());
      samples.push({ t: start + s * 1000, v: viewers, c: Math.round(comments) });
    }
    return {
      id: `demo-${idx + 1}`,
      title: TITLES[idx % TITLES.length],
      permalink: null,
      startedAt: start,
      endedAt: samples.at(-1).t,
      status: 'ended',
      source: 'recorded',
      demo: true,
      samples,
    };
  });
}

module.exports = { demoSessions };
