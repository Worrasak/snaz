const crypto = require('node:crypto');

// LINE Messaging API client (only the calls this app needs).
class LineClient {
  constructor({ token, fetchImpl = fetch, base = 'https://api.line.me' }) {
    this.token = token;
    this.fetch = fetchImpl;
    this.base = base;
  }

  async call(p, body) {
    const res = await this.fetch(`${this.base}${p}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => ({}));
      throw new Error(`LINE API ${res.status}: ${detail.message || res.statusText || 'error'}`);
    }
    return res.json().catch(() => ({}));
  }

  broadcast(messages) {
    return this.call('/v2/bot/message/broadcast', { messages });
  }

  async multicast(to, messages) {
    for (let i = 0; i < to.length; i += 500) {
      await this.call('/v2/bot/message/multicast', { to: to.slice(i, i + 500), messages });
    }
  }

  push(to, messages) {
    return this.call('/v2/bot/message/push', { to, messages });
  }

  reply(replyToken, messages) {
    return this.call('/v2/bot/message/reply', { replyToken, messages });
  }
}

function verifySignature(rawBody, secret, signature) {
  if (!secret || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(String(signature), 'base64');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const OPT_OUT = ['หยุดแจ้งเตือน', 'ยกเลิกแจ้งเตือน', 'stop', 'unsubscribe'];
const OPT_IN = ['รับแจ้งเตือน', 'แจ้งเตือน', 'subscribe'];

const TEXT = {
  welcome: 'ขอบคุณที่เพิ่มเพื่อน 🙏 เราจะส่งข้อความเตือนก่อนเริ่มไลฟ์ให้\nถ้าไม่อยากรับ พิมพ์ "หยุดแจ้งเตือน" ได้ตลอด',
  optedOut: 'ยกเลิกการแจ้งเตือนไลฟ์แล้ว ถ้าอยากรับอีก พิมพ์ "รับแจ้งเตือน"',
  optedIn: 'เปิดการแจ้งเตือนไลฟ์แล้ว 🔔 พิมพ์ "หยุดแจ้งเตือน" เพื่อยกเลิกได้ตลอด',
};

// Keeps the subscriber list in step with follows, blocks and opt-in/out keywords.
async function handleWebhookEvents(events, store, client, now = Date.now()) {
  const subs = store.data.subscribers;
  const reply = async (event, text) => {
    if (client && event.replyToken) {
      try {
        await client.reply(event.replyToken, [{ type: 'text', text }]);
      } catch (err) {
        store.addLog('error', `ตอบกลับ LINE ไม่สำเร็จ: ${err.message}`);
      }
    }
  };

  for (const event of events || []) {
    const userId = event.source?.type === 'user' ? event.source.userId : null;
    if (!userId) continue;

    if (event.type === 'follow') {
      subs[userId] = { optedIn: true, since: now, via: 'follow' };
      store.addLog('subscriber', 'มีคนเพิ่มเพื่อน LINE OA (รับแจ้งเตือน)');
      await reply(event, TEXT.welcome);
    } else if (event.type === 'unfollow') {
      delete subs[userId];
      store.addLog('subscriber', 'มีคนบล็อก LINE OA (เอาออกจากรายชื่อ)');
    } else if (event.type === 'message' && event.message?.type === 'text') {
      const text = event.message.text.trim().toLowerCase();
      if (OPT_OUT.includes(text)) {
        subs[userId] = { ...(subs[userId] || {}), optedIn: false, since: now, via: 'keyword' };
        store.addLog('subscriber', 'มีคนยกเลิกรับแจ้งเตือน');
        await reply(event, TEXT.optedOut);
      } else if (OPT_IN.includes(text)) {
        subs[userId] = { ...(subs[userId] || {}), optedIn: true, since: now, via: 'keyword' };
        store.addLog('subscriber', 'มีคนเปิดรับแจ้งเตือน');
        await reply(event, TEXT.optedIn);
      }
    }
  }
  store.save();
}

module.exports = { LineClient, verifySignature, handleWebhookEvents };
