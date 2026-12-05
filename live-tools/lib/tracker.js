const { listLiveVideos, commentCount, videoInsights, permalink, liveTitle, parseTime } = require('./facebook');

// One polling step: record the current viewer count of every live broadcast on the Page,
// and close sessions that are no longer live.
async function pollLive({ client, store, pageId, insightMetrics = [], now = Date.now() }) {
  const lives = await listLiveVideos(client, pageId, ['LIVE']);
  const seen = new Set();

  for (const lv of lives) {
    seen.add(lv.id);
    let s = store.data.sessions[lv.id];
    if (!s) {
      s = store.data.sessions[lv.id] = {
        id: lv.id,
        title: liveTitle(lv),
        permalink: permalink(lv.permalink_url),
        startedAt: parseTime(lv.broadcast_start_time, now),
        status: 'live',
        source: 'recorded',
        videoId: lv.video?.id || null,
        samples: [],
      };
      store.addLog('live', `เริ่มบันทึกไลฟ์: ${s.title}`);
    }
    s.status = 'live';
    const sample = { t: now, v: Number(lv.live_views) || 0 };
    const c = await commentCount(client, lv.id);
    if (c != null) sample.c = c;
    s.samples.push(sample);
  }

  const ended = [];
  for (const s of Object.values(store.data.sessions)) {
    if (s.status === 'live' && !seen.has(s.id)) {
      s.status = 'ended';
      s.endedAt = s.samples.at(-1)?.t ?? now;
      ended.push(s);
      store.addLog('live', `ไลฟ์จบแล้ว: ${s.title}`);
    }
  }
  for (const s of ended) {
    if (s.videoId && insightMetrics.length) s.insights = await videoInsights(client, s.videoId, insightMetrics);
  }

  store.save();
  return { live: lives.length, ended: ended.length };
}

// Pull past broadcasts (no minute-by-minute data, only totals from insights).
async function importPastLives({ client, store, pageId, insightMetrics = [], limit = 25 }) {
  const vods = await listLiveVideos(client, pageId, ['VOD'], limit);
  let added = 0;
  for (const lv of vods) {
    const existing = store.data.sessions[lv.id];
    if (existing) {
      if (!existing.insights && existing.videoId && insightMetrics.length) {
        existing.insights = await videoInsights(client, existing.videoId, insightMetrics);
      }
      continue;
    }
    const videoId = lv.video?.id || null;
    store.data.sessions[lv.id] = {
      id: lv.id,
      title: liveTitle(lv),
      permalink: permalink(lv.permalink_url),
      startedAt: parseTime(lv.broadcast_start_time || lv.creation_time, Date.now()),
      status: 'ended',
      source: 'imported',
      videoId,
      durationMin: lv.video?.length ? Math.round(lv.video.length / 6) / 10 : null,
      samples: [],
      insights: videoId && insightMetrics.length ? await videoInsights(client, videoId, insightMetrics) : {},
    };
    added++;
  }
  if (added) store.addLog('import', `นำเข้าไลฟ์ย้อนหลัง ${added} รายการ`);
  store.save();
  return { found: vods.length, added };
}

async function listScheduledLives({ client, pageId }) {
  const items = await listLiveVideos(client, pageId, ['SCHEDULED_UNPUBLISHED', 'SCHEDULED_LIVE']);
  return items
    .map((lv) => ({
      id: lv.id,
      title: liveTitle(lv),
      startAt: lv.planned_start_time ? new Date(parseTime(lv.planned_start_time, 0)).toISOString() : null,
      link: permalink(lv.permalink_url),
    }))
    .filter((x) => x.startAt);
}

module.exports = { pollLive, importPastLives, listScheduledLives };
