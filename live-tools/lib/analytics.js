// Pure functions that turn recorded viewer samples into insights.
// A sample is { t: epoch ms, v: concurrent viewers, c?: cumulative comment count }.

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function sortedSamples(session) {
  return (session.samples || []).slice().sort((a, b) => a.t - b.t);
}

// Moments where the audience fell (or grew) sharply compared with the last `windowMs`.
function findChanges(samples, kind, opts = {}) {
  const { windowMs = 120000, minPct = 0.2, minAbs = 5, mergeMs = 180000, max = 5, skipStartMs = 0 } = opts;
  if (samples.length < 2) return [];
  const start = samples[0].t;
  const found = [];
  let j = 0;
  for (let i = 1; i < samples.length; i++) {
    while (samples[i].t - samples[j].t > windowMs) j++;
    // The whole comparison window must lie after the skipped opening period.
    if (samples[j].t - start < skipStartMs || j >= i) continue;
    let ref = samples[j].v;
    let refT = samples[j].t;
    for (let k = j + 1; k < i; k++) {
      if (kind === 'drop' ? samples[k].v > ref : samples[k].v < ref) {
        ref = samples[k].v;
        refT = samples[k].t;
      }
    }
    const cur = samples[i].v;
    const diff = kind === 'drop' ? ref - cur : cur - ref;
    const pct = diff / Math.max(ref, 1);
    if (diff >= minAbs && pct >= minPct) found.push({ t: samples[i].t, fromT: refT, from: ref, to: cur, pct, diff });
  }

  // Consecutive detections describe the same event: keep the biggest one of each cluster.
  const clusters = [];
  let clusterEnd = -Infinity;
  for (const f of found) {
    if (f.t - clusterEnd <= mergeMs) {
      const best = clusters[clusters.length - 1];
      if (f.diff > best.diff) clusters[clusters.length - 1] = f;
    } else {
      clusters.push(f);
    }
    clusterEnd = f.t;
  }

  return clusters
    .sort((a, b) => b.diff - a.diff)
    .slice(0, max)
    .sort((a, b) => a.t - b.t)
    .map((f) => ({
      t: f.t,
      minute: Math.round((f.t - start) / 60000),
      fromMinute: Math.round((f.fromT - start) / 60000),
      from: f.from,
      to: f.to,
      pct: Math.round(f.pct * 100),
    }));
}

function round1(x) {
  return x == null ? null : Math.round(x * 10) / 10;
}

function summarizeSession(session) {
  const samples = sortedSamples(session);
  const base = {
    id: session.id,
    title: session.title,
    permalink: session.permalink || null,
    startedAt: session.startedAt ?? samples[0]?.t ?? null,
    status: session.status,
    source: session.source,
    demo: !!session.demo,
    insights: session.insights || {},
    sampleCount: samples.length,
  };

  if (samples.length < 2) {
    return {
      ...base,
      durationMin: session.durationMin ?? 0,
      peak: samples[0]?.v ?? null,
      peakMinute: samples.length ? 0 : null,
      avgViewers: samples[0]?.v ?? null,
      endViewers: samples[0]?.v ?? null,
      endRetention: null,
      commentsTotal: null,
      commentsPerMin: null,
      dropOffs: [],
      gains: [],
    };
  }

  const first = samples[0];
  const last = samples[samples.length - 1];
  const durMs = last.t - first.t;
  let peak = -1;
  let peakAt = first.t;
  let area = 0;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].v > peak) {
      peak = samples[i].v;
      peakAt = samples[i].t;
    }
    if (i > 0) area += ((samples[i].v + samples[i - 1].v) / 2) * (samples[i].t - samples[i - 1].t);
  }

  const withComments = samples.filter((x) => x.c != null);
  const commentsTotal = withComments.length >= 2 ? withComments.at(-1).c - withComments[0].c : null;
  const durationMin = durMs / 60000;

  return {
    ...base,
    durationMin: round1(durationMin),
    peak,
    peakMinute: Math.round((peakAt - first.t) / 60000),
    avgViewers: round1(durMs ? area / durMs : first.v),
    endViewers: last.v,
    endRetention: peak > 0 ? Math.round((last.v / peak) * 100) : null,
    commentsTotal,
    commentsPerMin: commentsTotal != null && durationMin > 0 ? round1(commentsTotal / durationMin) : null,
    dropOffs: findChanges(samples, 'drop'),
    gains: findChanges(samples, 'gain', { skipStartMs: 3 * 60000 }),
  };
}

function weekdayHour(t, timezone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(t));
  const day = DAYS.indexOf(parts.find((p) => p.type === 'weekday').value);
  const hour = Number(parts.find((p) => p.type === 'hour').value) % 24;
  return { day, hour };
}

// Which weekday/hour start times got the biggest audience. Only sessions with recorded
// viewer curves count, so imported totals and live-sampled peaks aren't mixed.
function bestTimeSlots(summaries, timezone = 'Asia/Bangkok') {
  const cells = new Map();
  for (const s of summaries) {
    if (s.sampleCount < 2 || s.peak == null || s.startedAt == null) continue;
    const { day, hour } = weekdayHour(s.startedAt, timezone);
    const key = `${day}-${hour}`;
    const cell = cells.get(key) || { day, hour, count: 0, sumPeak: 0, sumAvg: 0 };
    cell.count++;
    cell.sumPeak += s.peak;
    cell.sumAvg += s.avgViewers;
    cells.set(key, cell);
  }
  const list = [...cells.values()].map((c) => ({
    day: c.day,
    hour: c.hour,
    count: c.count,
    avgPeak: Math.round(c.sumPeak / c.count),
    avgViewers: Math.round(c.sumAvg / c.count),
  }));
  const top = list.slice().sort((a, b) => b.avgPeak - a.avgPeak || b.count - a.count).slice(0, 3);
  return { cells: list, top, sessions: list.reduce((n, c) => n + c.count, 0) };
}

module.exports = { summarizeSession, findChanges, bestTimeSlots, weekdayHour };
