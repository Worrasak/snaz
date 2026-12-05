// Read-only Facebook Graph API client for a Page's live videos.
// Needs a Page access token with pages_read_engagement, pages_read_user_content and read_insights.

class GraphError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

class GraphClient {
  constructor({ token, version = 'v24.0', fetchImpl = fetch, base = 'https://graph.facebook.com' }) {
    this.token = token;
    this.version = version;
    this.fetch = fetchImpl;
    this.base = base;
  }

  async get(p, params = {}) {
    const url = new URL(`${this.base}/${this.version}/${String(p).replace(/^\//, '')}`);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    }
    const res = await this.fetch(url, { headers: { authorization: `Bearer ${this.token}` } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) {
      throw new GraphError(body.error?.message || `Graph API HTTP ${res.status}`, {
        status: res.status,
        code: body.error?.code,
      });
    }
    return body;
  }
}

const LIVE_FIELDS = [
  'id', 'title', 'description', 'status', 'live_views', 'creation_time',
  'broadcast_start_time', 'planned_start_time', 'permalink_url', 'video{id,length}',
].join(',');

async function listLiveVideos(client, pageId, statuses, limit = 25) {
  const body = await client.get(`${pageId}/live_videos`, {
    broadcast_status: statuses,
    fields: LIVE_FIELDS,
    limit: String(limit),
  });
  return body.data || [];
}

async function commentCount(client, liveId) {
  try {
    const body = await client.get(`${liveId}/comments`, { summary: 'true', limit: '0' });
    return body.summary?.total_count ?? null;
  } catch {
    return null;
  }
}

// Metrics are fetched one by one so a metric Meta has retired doesn't sink the rest.
async function videoInsights(client, videoId, metrics) {
  const out = {};
  for (const metric of metrics) {
    try {
      const body = await client.get(`${videoId}/video_insights`, { metric });
      const value = body.data?.[0]?.values?.[0]?.value;
      if (value !== undefined) out[metric] = value;
    } catch {
      // ignore unsupported metric
    }
  }
  return out;
}

function permalink(raw) {
  if (!raw) return null;
  return raw.startsWith('/') ? `https://www.facebook.com${raw}` : raw;
}

function liveTitle(lv) {
  return (lv.title || lv.description || '').trim().slice(0, 120) || 'ไลฟ์ไม่มีชื่อ';
}

function parseTime(value, fallback) {
  const t = value ? Date.parse(value) : NaN;
  return Number.isFinite(t) ? t : fallback;
}

module.exports = { GraphClient, GraphError, listLiveVideos, commentCount, videoInsights, permalink, liveTitle, parseTime };
