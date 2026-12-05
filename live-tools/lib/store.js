const fs = require('node:fs');
const path = require('node:path');

const empty = () => ({ sessions: {}, schedules: [], subscribers: {}, log: [] });

// Tiny JSON-file database. Pass file = null for an in-memory store (tests).
class Store {
  constructor(file) {
    this.file = file;
    this.data = empty();
    if (file && fs.existsSync(file)) {
      this.data = { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }

  addLog(type, message, extra = {}) {
    this.data.log.unshift({ t: Date.now(), type, message, ...extra });
    if (this.data.log.length > 300) this.data.log.length = 300;
  }

  optedInSubscriberIds() {
    return Object.entries(this.data.subscribers).filter(([, s]) => s.optedIn).map(([id]) => id);
  }
}

module.exports = { Store };
