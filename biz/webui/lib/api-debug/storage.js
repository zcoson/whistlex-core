const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const config = require('./config');

// 单文件仓库：集合与请求已改为目录式存储（见 collectionStore.js），不在此列
const FILES = ['history', 'environments'];
const DEFAULTS = { history: [], environments: [] };

class Storage {
  constructor(dir) {
    this.dir = dir;
    this.cache = {};
    this.queue = new Map();
  }

  file(name) {
    return path.join(this.dir, `${name}.json`);
  }

  assertName(name) {
    if (!FILES.includes(name)) throw new Error(`unknown store: ${name}`);
  }

  // Settings 里切换数据保存目录：清缓存并重新初始化新目录
  async setDir(dir) {
    this.dir = dir;
    this.cache = {};
    this.queue = new Map();
    await this.init();
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
    for (const name of FILES) {
      const file = this.file(name);
      if (!fs.existsSync(file)) {
        await this.write(name, DEFAULTS[name]);
      } else {
        const parsed = await fsp.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
        this.cache[name] = Array.isArray(parsed) ? parsed : DEFAULTS[name];
      }
    }
  }

  async read(name) {
    this.assertName(name);
    if (!this.cache[name]) {
      const parsed = await fsp.readFile(this.file(name), 'utf8').then(JSON.parse).catch(() => null);
      this.cache[name] = Array.isArray(parsed) ? parsed : DEFAULTS[name];
    }
    return this.cache[name];
  }

  // 原子写，避免进程退出时产生半截 JSON
  async write(name, data) {
    this.assertName(name);
    const tmp = `${this.file(name)}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await fsp.rename(tmp, this.file(name));
    this.cache[name] = data;
    return data;
  }

  // 同一文件的读-改-写串行化，避免并发请求互相覆盖
  async update(name, fn) {
    const prev = this.queue.get(name) || Promise.resolve();
    const next = prev.then(async () => {
      const current = await this.read(name);
      const result = await fn(current);
      return this.write(name, result);
    });
    this.queue.set(name, next.catch(() => {}));
    return next;
  }
}

module.exports = new Storage(config.getDataDir());
module.exports.FILES = FILES;
