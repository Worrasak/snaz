const $ = (sel) => document.querySelector(sel);
const DAY_TH = ['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];
const DAY_TH_FULL = ['จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์'];
let status = {};
let selectedId = null;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
const num = (n) => (n == null ? '–' : Number(n).toLocaleString('th-TH'));

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body ? { 'content-type': 'application/json' } : undefined,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}

function fmtDate(t, withTime = true) {
  return new Intl.DateTimeFormat('th-TH', {
    timeZone: status.timezone,
    weekday: 'short', day: 'numeric', month: 'short',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(new Date(t));
}

function offsetLabel(m) {
  if (m === 0) return 'ตอนเริ่ม';
  if (m % 1440 === 0) return `${m / 1440} วัน`;
  if (m % 60 === 0) return `${m / 60} ชม.`;
  return `${m} นาที`;
}

// ---------- tabs ----------
document.querySelectorAll('.tabs button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${btn.dataset.tab}`));
    if (btn.dataset.tab === 'log') loadLog();
    if (btn.dataset.tab === 'reminders') loadSchedules();
  });
});

// ---------- status ----------
async function loadStatus() {
  status = await api('/api/status');
  const pills = [];
  pills.push(status.fbConfigured
    ? `<span class="pill ${status.pollError ? 'warn' : 'ok'}">Facebook: ${status.pollError ? 'มีปัญหา' : 'เชื่อมแล้ว'}</span>`
    : '<span class="pill warn">Facebook: ข้อมูลตัวอย่าง</span>');
  pills.push(status.lineConfigured
    ? '<span class="pill ok">LINE: พร้อมส่ง</span>'
    : '<span class="pill warn">LINE: โหมดทดลอง</span>');
  pills.push(`<span class="pill">ผู้รับแจ้งเตือน ${num(status.subscribers.optedIn)} คน</span>`);
  if (status.lastPoll?.live) pills.unshift(`<span class="pill live">● กำลังไลฟ์ (${status.lastPoll.live})</span>`);
  $('#status').innerHTML = pills.join('');
  $('#demo-banner').hidden = !status.demo;
  $('#fb-actions').hidden = !status.fbConfigured;
  $('#fb-scheduled-wrap').hidden = !status.fbConfigured;
  $('#line-banner').hidden = status.lineConfigured;
  $('#sub-count').textContent = num(status.subscribers.optedIn);
  if (status.pollError) $('#fb-msg').textContent = `ดึงข้อมูลล่าสุดไม่สำเร็จ: ${status.pollError.message}`;
}

// ---------- analytics ----------
async function loadAnalytics() {
  const [sessions, best] = await Promise.all([api('/api/sessions'), api('/api/best-times')]);
  renderOverview(sessions, best);
  renderHeatmap(best);
  renderSessions(sessions);
  if (!selectedId && sessions.length) selectedId = sessions.find((s) => s.sampleCount > 1)?.id;
  if (selectedId) loadDetail(selectedId);
}

function renderOverview(sessions, best) {
  const rec = sessions.filter((s) => s.sampleCount > 1);
  const avg = (arr) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : null);
  const last5 = rec.slice(0, 5).map((s) => s.peak);
  const prev5 = rec.slice(5, 10).map((s) => s.peak);
  const trend = last5.length && prev5.length ? Math.round(((avg(last5) - avg(prev5)) / Math.max(avg(prev5), 1)) * 100) : null;
  const top = best.top[0];
  const kpis = [
    ['ไลฟ์ที่บันทึกไว้', num(sessions.length), `${rec.length} ไลฟ์มีกราฟคนดู`],
    ['พีคเฉลี่ย (5 ไลฟ์ล่าสุด)', num(avg(last5)), trend == null ? '' : `${trend >= 0 ? '▲' : '▼'} ${Math.abs(trend)}% จาก 5 ไลฟ์ก่อนหน้า`],
    ['คนดูเฉลี่ยต่อไลฟ์', num(avg(rec.map((s) => s.avgViewers))), 'เฉลี่ยตลอดทั้งไลฟ์'],
    ['อยู่ดูถึงท้ายไลฟ์', rec.length ? `${avg(rec.map((s) => s.endRetention ?? 0))}%` : '–', 'ของยอดพีค'],
    ['เวลาที่ดีที่สุด', top ? `${DAY_TH[top.day]} ${String(top.hour).padStart(2, '0')}:00` : '–', top ? `พีคเฉลี่ย ${num(top.avgPeak)} คน · ${top.count} ไลฟ์` : 'ต้องมีไลฟ์ที่บันทึกก่อน'],
  ];
  $('#overview').innerHTML = kpis.map(([l, v, s]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${v}</div><div class="sub">${esc(s)}</div></div>`).join('');
}

function renderHeatmap(best) {
  $('#best-top').innerHTML = best.top.length
    ? best.top.map((c, i) => `<span class="chip">${['🥇', '🥈', '🥉'][i]} ${DAY_TH_FULL[c.day]} ${String(c.hour).padStart(2, '0')}:00 · พีคเฉลี่ย ${num(c.avgPeak)} (${c.count} ไลฟ์)</span>`).join('')
    : '<span class="muted">ยังไม่มีข้อมูล: ระบบจะเริ่มบันทึกอัตโนมัติเมื่อเพจไลฟ์</span>';
  const max = Math.max(1, ...best.cells.map((c) => c.avgPeak));
  const map = new Map(best.cells.map((c) => [`${c.day}-${c.hour}`, c]));
  let html = '<table class="heatmap"><tr><th></th>';
  for (let h = 0; h < 24; h++) html += `<th>${h}</th>`;
  html += '</tr>';
  for (let d = 0; d < 7; d++) {
    html += `<tr><th>${DAY_TH[d]}</th>`;
    for (let h = 0; h < 24; h++) {
      const c = map.get(`${d}-${h}`);
      if (!c) { html += '<td></td>'; continue; }
      const a = 0.25 + 0.75 * (c.avgPeak / max);
      html += `<td style="background: rgba(37,99,235,${a.toFixed(2)})" data-tip="${DAY_TH_FULL[d]} ${h}:00 · พีคเฉลี่ย ${c.avgPeak} คน · เฉลี่ย ${c.avgViewers} คน · ${c.count} ไลฟ์">${c.count}</td>`;
    }
    html += '</tr>';
  }
  $('#heatmap').innerHTML = `${html}</table>`;
}

function renderSessions(sessions) {
  $('#sessions tbody').innerHTML = sessions.map((s) => {
    const tags = [
      s.status === 'live' ? '<span class="tag live">● LIVE</span>' : '',
      s.source === 'imported' ? '<span class="tag">ย้อนหลัง</span>' : '',
      s.demo ? '<span class="tag">ตัวอย่าง</span>' : '',
    ].join('');
    const views = s.insights?.total_video_views;
    return `<tr data-id="${esc(s.id)}" class="${s.id === selectedId ? 'selected' : ''}">
      <td>${s.startedAt ? fmtDate(s.startedAt) : '–'}</td>
      <td>${esc(s.title)}${tags}${views != null ? `<div class="muted small">ยอดวิวรวม ${num(views)}</div>` : ''}</td>
      <td>${num(s.durationMin)}</td>
      <td>${num(s.peak)}</td>
      <td>${num(s.avgViewers)}</td>
      <td>${s.endRetention == null ? '–' : `${s.endRetention}%`}</td>
      <td>${num(s.commentsPerMin)}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="7" class="muted">ยังไม่มีไลฟ์</td></tr>';
  document.querySelectorAll('#sessions tbody tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', () => {
      selectedId = tr.dataset.id;
      document.querySelectorAll('#sessions tbody tr').forEach((r) => r.classList.toggle('selected', r === tr));
      loadDetail(selectedId);
    });
  });
}

async function loadDetail(id) {
  const s = await api(`/api/sessions/${encodeURIComponent(id)}`);
  const el = $('#detail');
  el.hidden = false;
  const insights = Object.entries(s.insights || {});
  const insightNames = {
    total_video_views: 'ยอดวิวรวม',
    total_video_avg_time_watched: 'เวลาดูเฉลี่ย (วินาที)',
    total_video_view_total_time: 'เวลาดูรวม (วินาที)',
  };
  const fmtInsight = (k, v) => (k.includes('time') ? Math.round(Number(v) / 1000) : v);

  el.innerHTML = `
    <h2>${esc(s.title)} ${s.permalink ? `<a href="${esc(s.permalink)}" target="_blank" rel="noopener" class="small">เปิดไลฟ์ ↗</a>` : ''}</h2>
    <div class="muted">${s.startedAt ? fmtDate(s.startedAt) : ''} · ${num(s.durationMin)} นาที</div>
    <div class="kpis" style="margin-top:12px">
      <div class="kpi"><div class="label">คนดูพร้อมกันสูงสุด</div><div class="value">${num(s.peak)}</div><div class="sub">${s.peakMinute != null ? `นาทีที่ ${s.peakMinute}` : ''}</div></div>
      <div class="kpi"><div class="label">คนดูเฉลี่ย</div><div class="value">${num(s.avgViewers)}</div></div>
      <div class="kpi"><div class="label">ตอนจบเหลือ</div><div class="value">${num(s.endViewers)}</div><div class="sub">${s.endRetention != null ? `${s.endRetention}% ของพีค` : ''}</div></div>
      <div class="kpi"><div class="label">คอมเมนต์</div><div class="value">${num(s.commentsTotal)}</div><div class="sub">${s.commentsPerMin != null ? `${s.commentsPerMin} ต่อนาที` : ''}</div></div>
      ${insights.map(([k, v]) => `<div class="kpi"><div class="label">${esc(insightNames[k] || k)}</div><div class="value">${num(fmtInsight(k, v))}</div><div class="sub">จาก Facebook Insights</div></div>`).join('')}
    </div>
    ${s.samples.length > 1 ? `
      ${chartSvg(s)}
      <div class="legend"><span><i style="background:var(--accent)"></i>คนดูพร้อมกัน</span><span><i style="background:#f59e0b"></i>คอมเมนต์ต่อนาที</span><span><i style="background:var(--drop)"></i>คนออกเยอะ</span><span><i style="background:var(--gain)"></i>คนเข้าเยอะ</span></div>
      <div class="events">
        <div><b class="drop">📉 ช่วงที่คนออก</b>${eventList(s.dropOffs, 'drop')}</div>
        <div><b class="gain">📈 ช่วงที่คนเข้า</b>${eventList(s.gains, 'gain')}</div>
      </div>
      <p class="muted small">💡 เปิดคลิปย้อนหลังที่นาทีเหล่านี้ ดูว่าตอนนั้นทำอะไรอยู่ (เปลี่ยนสินค้า เงียบนาน เสียง/ภาพมีปัญหา หรือแจกโค้ด) แล้วเอาไปปรับไลฟ์ครั้งหน้า</p>
    ` : '<p class="muted">ไลฟ์นี้ไม่มีกราฟรายนาที (นำเข้าย้อนหลัง หรือระบบไม่ได้เปิดตอนไลฟ์) ระบบจะบันทึกกราฟให้อัตโนมัติในไลฟ์ครั้งถัดไป</p>'}
  `;
  bindChart(s);
}

function eventList(list, cls) {
  if (!list.length) return '<p class="muted small">ไม่มีช่วงที่เปลี่ยนแรง</p>';
  return `<ul>${list.map((e) => `<li>นาทีที่ ${e.fromMinute}–${e.minute}: ${num(e.from)} → ${num(e.to)} คน <span class="${cls}">(${cls === 'drop' ? '−' : '+'}${e.pct}%)</span></li>`).join('')}</ul>`;
}

const W = 860, H = 280, PAD = { l: 44, r: 44, t: 14, b: 28 };

function chartSvg(s) {
  const samples = s.samples;
  const t0 = samples[0].t;
  const t1 = samples.at(-1).t;
  const maxV = Math.max(5, ...samples.map((x) => x.v)) * 1.1;
  const x = (t) => PAD.l + ((t - t0) / Math.max(t1 - t0, 1)) * (W - PAD.l - PAD.r);
  const y = (v) => H - PAD.b - (v / maxV) * (H - PAD.t - PAD.b);

  // comments per minute buckets
  const buckets = [];
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].c == null || samples[i - 1].c == null) continue;
    const m = Math.floor((samples[i].t - t0) / 60000);
    buckets[m] = (buckets[m] || 0) + Math.max(0, samples[i].c - samples[i - 1].c);
  }
  const maxC = Math.max(1, ...buckets.filter(Boolean)) * 1.3;
  const barW = Math.max(1, (W - PAD.l - PAD.r) / Math.max(1, (t1 - t0) / 60000) - 1);
  const bars = buckets.map((c, m) => (c ? `<rect x="${x(t0 + m * 60000)}" y="${H - PAD.b - (c / maxC) * (H - PAD.t - PAD.b)}" width="${barW}" height="${(c / maxC) * (H - PAD.t - PAD.b)}" fill="#f59e0b" opacity=".25"/>` : '')).join('');

  const line = samples.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const area = `${line}L${x(t1)},${H - PAD.b}L${x(t0)},${H - PAD.b}Z`;

  const marks = [...s.dropOffs.map((e) => [e, 'var(--drop)']), ...s.gains.map((e) => [e, 'var(--gain)'])]
    .map(([e, color]) => `<rect x="${x(t0 + e.fromMinute * 60000)}" y="${PAD.t}" width="${Math.max(2, x(e.t) - x(t0 + e.fromMinute * 60000))}" height="${H - PAD.t - PAD.b}" fill="${color}" opacity=".12"/><circle cx="${x(e.t)}" cy="${y(e.to)}" r="4" fill="${color}"/>`).join('');

  const grid = [];
  for (let i = 0; i <= 4; i++) {
    const v = (maxV / 4) * i;
    grid.push(`<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(v)}" y2="${y(v)}" stroke="#eef0f3"/><text x="${PAD.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#6b7280">${Math.round(v)}</text>`);
  }
  const totalMin = (t1 - t0) / 60000;
  const step = totalMin > 90 ? 15 : totalMin > 40 ? 10 : 5;
  for (let m = 0; m <= totalMin; m += step) {
    grid.push(`<text x="${x(t0 + m * 60000)}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#6b7280">${m}′</text>`);
  }

  return `<svg id="chart" class="chart" viewBox="0 0 ${W} ${H}">
    ${grid.join('')}${bars}${marks}
    <path d="${area}" fill="rgba(37,99,235,.12)"/><path d="${line}" fill="none" stroke="#2563eb" stroke-width="2"/>
    <line id="cursor" x1="0" x2="0" y1="${PAD.t}" y2="${H - PAD.b}" stroke="#94a3b8" stroke-dasharray="3 3" visibility="hidden"/>
    <rect id="hover" x="${PAD.l}" y="${PAD.t}" width="${W - PAD.l - PAD.r}" height="${H - PAD.t - PAD.b}" fill="transparent"/>
  </svg>`;
}

function bindChart(s) {
  const svg = $('#chart');
  if (!svg) return;
  const tip = $('#tooltip');
  const cursor = svg.querySelector('#cursor');
  const samples = s.samples;
  const t0 = samples[0].t;
  const t1 = samples.at(-1).t;
  svg.querySelector('#hover').addEventListener('mousemove', (ev) => {
    const r = svg.getBoundingClientRect();
    const sx = ((ev.clientX - r.left) / r.width) * W;
    const t = t0 + ((sx - PAD.l) / (W - PAD.l - PAD.r)) * (t1 - t0);
    let best = samples[0];
    for (const p of samples) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    const px = PAD.l + ((best.t - t0) / Math.max(t1 - t0, 1)) * (W - PAD.l - PAD.r);
    cursor.setAttribute('x1', px);
    cursor.setAttribute('x2', px);
    cursor.setAttribute('visibility', 'visible');
    const min = Math.floor((best.t - t0) / 60000);
    const sec = String(Math.round(((best.t - t0) / 1000) % 60)).padStart(2, '0');
    tip.textContent = `${min}:${sec} · ${best.v.toLocaleString('th-TH')} คนดู${best.c != null ? ` · คอมเมนต์สะสม ${best.c}` : ''}`;
    tip.style.left = `${ev.clientX + 12}px`;
    tip.style.top = `${ev.clientY - 30}px`;
    tip.hidden = false;
  });
  svg.querySelector('#hover').addEventListener('mouseleave', () => {
    tip.hidden = true;
    cursor.setAttribute('visibility', 'hidden');
  });
}

document.addEventListener('mouseover', (ev) => {
  const tip = $('#tooltip');
  const td = ev.target.closest?.('[data-tip]');
  if (!td) { if (!ev.target.closest?.('#chart')) tip.hidden = true; return; }
  const r = td.getBoundingClientRect();
  tip.textContent = td.dataset.tip;
  tip.style.left = `${r.left}px`;
  tip.style.top = `${r.top - 30}px`;
  tip.hidden = false;
});

$('#btn-poll').addEventListener('click', async () => {
  $('#fb-msg').textContent = 'กำลังดึงข้อมูล…';
  try {
    const r = await api('/api/fb/poll', { method: 'POST' });
    $('#fb-msg').textContent = r.live ? `กำลังไลฟ์อยู่ ${r.live} รายการ บันทึกแล้ว` : 'ตอนนี้เพจไม่ได้ไลฟ์';
    refresh();
  } catch (err) {
    $('#fb-msg').textContent = `ไม่สำเร็จ: ${err.message}`;
  }
});

$('#btn-import').addEventListener('click', async () => {
  $('#fb-msg').textContent = 'กำลังนำเข้า…';
  try {
    const r = await api('/api/fb/import', { method: 'POST' });
    $('#fb-msg').textContent = `พบ ${r.found} ไลฟ์ นำเข้าใหม่ ${r.added} รายการ`;
    refresh();
  } catch (err) {
    $('#fb-msg').textContent = `ไม่สำเร็จ: ${err.message}`;
  }
});

// ---------- reminders ----------
function toLocalInput(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function loadSchedules() {
  const list = await api('/api/schedules');
  const now = Date.now();
  $('#schedules').innerHTML = list.map((s) => {
    const past = Date.parse(s.startAt) < now;
    const offsets = s.offsets.map((o) => {
      const st = s.sent[o];
      const cls = !st ? '' : st.skipped ? 'skipped' : st.ok ? 'sent' : 'failed';
      const title = !st ? 'ยังไม่ถึงเวลา' : st.skipped ? 'ข้ามไป (ตั้งเวลาช้ากว่ากำหนด)' : st.ok ? (st.dryRun ? 'ส่งแบบทดลอง' : 'ส่งแล้ว') : `ส่งไม่สำเร็จ: ${st.error}`;
      return `<span class="offset ${cls}" title="${esc(title)}">${st?.ok ? '✓ ' : ''}${offsetLabel(o)}</span>`;
    }).join('');
    return `<div class="schedule" data-id="${s.id}">
      <div class="title">${esc(s.title)}</div>
      <div class="when">${fmtDate(Date.parse(s.startAt))} · ${s.audience === 'all' ? 'เพื่อนทุกคน' : 'คนที่รับแจ้งเตือน'}${past ? ' · <b>เริ่มไปแล้ว</b>' : ''}</div>
      <div class="offsets">${offsets}</div>
      <button data-act="test">👁 ดูตัวอย่าง/ทดสอบส่ง</button>
      <button data-act="cancel" class="danger">ยกเลิก</button>
      <div class="preview" hidden></div>
    </div>`;
  }).join('') || '<p class="muted">ยังไม่มีไลฟ์ที่ตั้งเวลาไว้</p>';

  document.querySelectorAll('.schedule').forEach((card) => {
    card.querySelector('[data-act=test]').addEventListener('click', async () => {
      const box = card.querySelector('.preview');
      try {
        const r = await api(`/api/schedules/${card.dataset.id}/test`, { method: 'POST', body: '{}' });
        box.textContent = `${r.text}\n\n${r.sent ? '✅ ส่งทดสอบเข้า LINE ของแอดมินแล้ว' : 'ℹ️ แสดงตัวอย่างเท่านั้น (ใส่ LINE_ADMIN_USER_ID เพื่อส่งทดสอบเข้า LINE ตัวเอง)'}`;
      } catch (err) {
        box.textContent = `ไม่สำเร็จ: ${err.message}`;
      }
      box.hidden = false;
    });
    card.querySelector('[data-act=cancel]').addEventListener('click', async () => {
      if (!confirm('ยกเลิกการแจ้งเตือนไลฟ์นี้?')) return;
      await api(`/api/schedules/${card.dataset.id}`, { method: 'DELETE' });
      loadSchedules();
    });
  });
}

$('#schedule-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const body = {
    title: f.elements.title.value,
    startAt: f.elements.startAt.value ? new Date(f.elements.startAt.value).toISOString() : '',
    link: f.elements.link.value,
    offsets: [...f.querySelectorAll('input[name=offsets]:checked')].map((i) => Number(i.value)),
    audience: f.querySelector('input[name=audience]:checked').value,
    message: f.elements.message.value,
  };
  try {
    await api('/api/schedules', { method: 'POST', body: JSON.stringify(body) });
    $('#form-msg').textContent = '✅ บันทึกแล้ว';
    f.reset();
    loadSchedules();
  } catch (err) {
    $('#form-msg').textContent = `❌ ${err.message}`;
  }
});

$('#btn-fb-scheduled').addEventListener('click', async () => {
  const box = $('#fb-scheduled');
  box.textContent = 'กำลังโหลด…';
  try {
    const list = await api('/api/fb/scheduled');
    box.innerHTML = list.length ? '' : '<span class="muted">ไม่พบไลฟ์ที่ตั้งเวลาไว้บน Facebook</span>';
    for (const item of list) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = `${item.title} · ${fmtDate(Date.parse(item.startAt))}`;
      b.addEventListener('click', () => {
        const f = $('#schedule-form');
        f.elements.title.value = item.title;
        f.elements.startAt.value = toLocalInput(item.startAt);
        if (item.link) f.elements.link.value = item.link;
      });
      box.appendChild(b);
    }
  } catch (err) {
    box.textContent = `ไม่สำเร็จ: ${err.message}`;
  }
});

// ---------- log ----------
async function loadLog() {
  const log = await api('/api/log');
  $('#log').innerHTML = log.map((l) => `<li class="${l.type === 'error' ? 'error' : ''}"><time>${fmtDate(l.t)}</time>${esc(l.message)}</li>`).join('') || '<li class="muted">ยังไม่มีบันทึก</li>';
}

async function refresh() {
  await loadStatus();
  await loadAnalytics();
}

refresh().then(loadSchedules).catch((err) => {
  document.querySelector('main').insertAdjacentHTML('afterbegin', `<div class="banner">โหลดข้อมูลไม่สำเร็จ: ${esc(err.message)}</div>`);
});
setInterval(async () => {
  await loadStatus();
  if (status.lastPoll?.live) loadAnalytics();
}, 30000);
