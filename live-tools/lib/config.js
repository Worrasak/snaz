const path = require('node:path');

function loadConfig(env = process.env) {
  const fbToken = env.FB_PAGE_TOKEN || '';
  return {
    port: Number(env.PORT || 3070),
    host: env.HOST || '127.0.0.1',
    dataFile: env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json'),
    timezone: env.TIMEZONE || 'Asia/Bangkok',
    adminPassword: env.ADMIN_PASSWORD || '',
    fb: {
      pageId: env.FB_PAGE_ID || '',
      token: fbToken,
      version: env.FB_GRAPH_VERSION || 'v24.0',
      pollSeconds: Math.max(10, Number(env.FB_POLL_SECONDS || 20)),
      insightMetrics: (env.FB_INSIGHT_METRICS || 'total_video_views,total_video_avg_time_watched,total_video_view_total_time')
        .split(',').map((s) => s.trim()).filter(Boolean),
    },
    line: {
      token: env.LINE_CHANNEL_ACCESS_TOKEN || '',
      secret: env.LINE_CHANNEL_SECRET || '',
      adminUserId: env.LINE_ADMIN_USER_ID || '',
    },
    // Without a Facebook token the dashboard shows sample data so it can be tried out.
    demo: env.DEMO === '1' || !fbToken || !env.FB_PAGE_ID,
  };
}

module.exports = { loadConfig };
