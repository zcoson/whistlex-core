const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { pinyin } = require('pinyin-pro');
const config = require('./config');
const { uid, now, createError } = require('./util');

// 布局（version 7）：
//   <api-debug>/collections.json                         集合配置（单 JSON 文件，parentId 表达多级树）
//   <api-debug>/collections/<集合目录>/<请求名称>.json     每个集合对应一个目录，1 个请求 1 个文件
//
// - 集合 id = 集合名称的拼音首字母 + '-' + 4 位随机字符（字母 + 数字），如「订单中心」→ ddzx-a7k2；
//   不含空格等特殊字符，全局唯一；新建时随机生成，冲突自动重试。
//   重命名时保留原随机后缀、仅更新拼音部分，目录同步改名，子集合的 parentId 跟随更新。
// - 请求文件内容不保存 collectionId：请求归属由所在目录决定（目录即集合）。
// - 请求文件名即请求名称（含路径非法字符时追加短哈希防冲突 / 越界）。
// - 展开集合时再读取该集合目录下的所有请求文件（listRequests(collectionId)）。
// - 每次读取都直接读文件、不设内存缓存；写入为「临时文件 + rename」原子写 + 串行锁。
const FILE_NAME = 'collections.json';
const DIR_NAME = 'collections';
const TRASH_NAME = '.removed';
const VERSION = 7;
const ID_SUFFIX_LEN = 4;
const ID_SUFFIX_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
// 新格式集合 id：<拼音首字母>-<4 位字母数字随机串>
const COLLECTION_ID_RE = /^([a-z][a-z0-9]*)-([a-z0-9]{4})$/;
const MAX_NAME = 80;
const MAX_BACKUPS = 3;
let BASE = config.getDataDir();
let FILE = path.join(BASE, FILE_NAME);
let DIR = path.join(BASE, DIR_NAME);

function validName(name) {
  const s = String(name || '').trim();
  return !!s && s.length <= MAX_NAME && !/[\u0000-\u001f]/.test(s);
}
function safeName(name) {
  const s = String(name || '').trim();
  if (!validName(s)) {
    throw createError(400, 'INVALID_NAME', `名称不合法（不能为空、超过 ${MAX_NAME} 字符或包含控制字符）: ${s}`);
  }
  return s;
}
function validId(id) {
  return /^[A-Za-z0-9_-]+$/.test(String(id || ''));
}
// 集合名称的拼音首字母：中文取每个字首字母，英文 / 数字保留，去掉空格与其它特殊字符，统一小写
function collectionPinyin(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  const parts = pinyin(s, { pattern: 'first', toneType: 'none', type: 'array', nonZh: 'consecutive' });
  return parts.join('').toLowerCase().replace(/[^a-z0-9]/g, '');
}
// 4 位随机字符（小写字母 + 数字），用 crypto 保证均匀随机；结果为字母与数字混合（至少各含 1 位）
function randomIdSuffix() {
  let out = '';
  for (let attempt = 0; attempt < 20; attempt++) {
    out = '';
    let hasLetter = false;
    let hasDigit = false;
    const bytes = crypto.randomBytes(ID_SUFFIX_LEN);
    for (let i = 0; i < ID_SUFFIX_LEN; i++) {
      const ch = ID_SUFFIX_CHARS[bytes[i] % ID_SUFFIX_CHARS.length];
      if (ch >= 'a' && ch <= 'z') hasLetter = true;
      else hasDigit = true;
      out += ch;
    }
    if (hasLetter && hasDigit) return out;
  }
  return out;
}
function splitCollectionId(id) {
  const m = COLLECTION_ID_RE.exec(String(id || ''));
  if (m) return { prefix: m[1], suffix: m[2] };
  return null;
}
// 后缀需为字母与数字混合（至少各含 1 位）
function isMixedSuffix(suffix) {
  return /[a-z]/.test(suffix) && /[0-9]/.test(suffix);
}
function safeCollectionPinyin(name) {
  const prefix = collectionPinyin(name);
  if (!prefix) {
    throw createError(400, 'INVALID_ID', `无法根据集合名称生成 ID（名称需包含中文、字母或数字）: ${name}`);
  }
  return prefix;
}
// 保留原 id 的随机后缀（重命名只更新拼音前缀）；原 id 没有后缀时重新生成
function idSuffixOf(id, meta) {
  const parts = splitCollectionId(id);
  if (parts) return parts.suffix;
  return uniqueIdSuffix(meta, id);
}
function uniqueIdSuffix(meta, excludeId) {
  const taken = new Set();
  for (const c of meta.collections || []) {
    if (c.id === excludeId) continue;
    const parts = splitCollectionId(c.id);
    if (parts) taken.add(parts.suffix);
  }
  for (let i = 0; i < 200; i++) {
    const suffix = randomIdSuffix();
    if (!taken.has(suffix)) return suffix;
  }
  // 36^4=1679616 种组合，兜底拼一段更长的随机串
  return randomIdSuffix() + randomIdSuffix();
}
// 新建集合 id：<拼音首字母>-<4 位随机串>；全局唯一，冲突自动重试
function newCollectionId(meta, name) {
  const prefix = safeCollectionPinyin(name);
  for (let i = 0; i < 50; i++) {
    const id = `${prefix}-${randomIdSuffix()}`;
    if (!meta.collections.some((c) => c.id === id)) return id;
  }
  throw createError(409, 'CONFLICT', `无法生成唯一的集合 ID，请重试: ${prefix}`);
}
// 重命名：只更新拼音前缀，保留原随机后缀；若新前缀 + 原后缀已被占用则重新生成后缀
function renamedCollectionId(meta, cur, name) {
  const prefix = safeCollectionPinyin(name);
  const suffix = idSuffixOf(cur.id, meta);
  let id = `${prefix}-${suffix}`;
  if (meta.collections.some((c) => c.id !== cur.id && c.id === id)) {
    id = `${prefix}-${uniqueIdSuffix(meta, cur.id)}`;
  }
  return id;
}
// 集合 id → 目录名：可读字符直接用，含特殊字符（如 / .. 空格）时退化为稳定哈希
function encodeSegment(id) {
  const s = String(id || '');
  if (/^[A-Za-z0-9._\-\u4e00-\u9fff]+$/.test(s) && s !== '.' && s !== '..') return s;
  return `_${crypto.createHash('sha1').update(s).digest('hex').slice(0, 16)}`;
}
function collectionDir(id) {
  return path.join(DIR, encodeSegment(id));
}
// 请求名称 → 文件名（不含 .json）：保留可读名称；含路径非法字符 / 过长 / 以点开头时追加短哈希
function requestFileBase(name) {
  const raw = String(name || '').trim();
  let base = raw.replace(/[\/\\:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim();
  if (!base) base = 'request';
  const tooLong = Buffer.byteLength(base, 'utf8') > 200;
  if (base !== raw || tooLong) {
    base = `${base.slice(0, 60)}-${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 8)}`;
  }
  return base;
}
function requestFile(collectionId, name) {
  return path.join(collectionDir(collectionId), `${requestFileBase(name)}.json`);
}
function emptyMeta() {
  return { version: VERSION, collections: [] };
}

let queue = Promise.resolve();
function withLock(fn) {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

async function readJson(file) {
  return fsp.readFile(file, 'utf8').then(JSON.parse).catch(() => null);
}
async function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fsp.rename(tmp, file);
}
async function backupMeta() {
  if (!fs.existsSync(FILE)) return;
  const stamp = Date.now();
  await fsp.copyFile(FILE, `${FILE}.bak-${stamp}`).catch(() => {});
  const baks = (await fsp.readdir(BASE).catch(() => []))
    .filter((n) => n.startsWith(`${FILE_NAME}.bak-`))
    .sort();
  for (const name of baks.slice(0, -MAX_BACKUPS)) {
    await fsp.unlink(path.join(BASE, name)).catch(() => {});
  }
}
function normalizeCollection(c) {
  const { requestCount, ...rest } = c; // eslint-disable-line no-unused-vars
  const name = String(c.name || '未命名集合').trim();
  return {
    ...rest,
    id: String(c.id || '').trim() || `${collectionPinyin(name) || 'c'}-${randomIdSuffix()}`,
    name,
    description: String(c.description || ''),
    parentId: c.parentId || null,
    createdAt: c.createdAt || now(),
    updatedAt: c.updatedAt || c.createdAt || now(),
  };
}
async function readMeta() {
  const data = await readJson(FILE);
  if (!data || !Array.isArray(data.collections)) return emptyMeta();
  return { version: VERSION, collections: data.collections.map(normalizeCollection) };
}
async function writeMeta(meta) {
  // requestCount 只作为接口返回值动态统计，不持久化进 collections.json
  const collections = meta.collections.map((c) => {
    const { requestCount, ...rest } = c; // eslint-disable-line no-unused-vars
    return rest;
  });
  await writeJson(FILE, { version: VERSION, collections });
}
// 请求文件内容不保存 collectionId（目录本身就是归属）；写盘前统一剔除旧字段
function stripCollectionId(item) {
  if (!item || typeof item !== 'object') return item;
  const { collectionId, ...rest } = item; // eslint-disable-line no-unused-vars
  return rest;
}
async function writeRequestFile(collectionId, item) {
  const dir = collectionDir(collectionId);
  await fsp.mkdir(dir, { recursive: true });
  item = stripCollectionId(item);
  let file = requestFile(collectionId, item.name);
  // 大小写不敏感文件系统（macOS / Windows）下不同请求名可能落到同一文件名，冲突时加短哈希区分
  if (fs.existsSync(file)) {
    const existing = await readJson(file);
    if (existing && existing.id !== item.id) {
      const base = requestFileBase(item.name);
      const hash = crypto.createHash('sha1').update(String(item.id)).digest('hex').slice(0, 8);
      file = path.join(dir, `${base}-${hash}.json`);
    }
  }
  await writeJson(file, item);
  return file;
}

function descendants(id, collections) {
  const out = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of collections) {
      if (c.parentId && out.has(c.parentId) && !out.has(c.id)) {
        out.add(c.id);
        changed = true;
      }
    }
  }
  return out;
}
function checkParent(meta, id, parentId) {
  if (!parentId) return null;
  const parent = meta.collections.find((c) => c.id === parentId);
  if (!parent) throw createError(404, 'NOT_FOUND', `上级集合不存在: ${parentId}`);
  if (id && descendants(id, meta.collections).has(parentId)) {
    throw createError(400, 'INVALID_PARENT', '不能将集合移动到自身或其子集合下');
  }
  return parentId;
}
function checkSameName(meta, parentId, name, excludeId) {
  if (meta.collections.some((c) => c.id !== excludeId && (c.parentId || null) === parentId && c.name === name)) {
    throw createError(409, 'CONFLICT', `同级已有同名集合: ${name}`);
  }
}
// 删除 / 覆盖时把旧目录移到 collections/.removed/<时间戳>-<目录名>，仅保留最近 3 份可恢复
async function trashDir(dir, label) {
  if (!fs.existsSync(dir)) return;
  const trashRoot = path.join(DIR, TRASH_NAME);
  await fsp.mkdir(trashRoot, { recursive: true });
  const target = path.join(trashRoot, `${Date.now()}-${label}`);
  await fsp.rename(dir, target).catch(() => {});
  const items = (await fsp.readdir(trashRoot).catch(() => [])).sort();
  for (const name of items.slice(0, -MAX_BACKUPS)) {
    await fsp.rm(path.join(trashRoot, name), { recursive: true, force: true }).catch(() => {});
  }
}

/* ------------------------------ 迁移 ------------------------------ */
// 旧布局 3：collections.json 内同时含 collections 与 requests 两个数组
async function migrateSingleFile(data) {
  if (!data || !Array.isArray(data.collections) || !Array.isArray(data.requests)) return false;
  const collections = data.collections.map(normalizeCollection);
  await fsp.mkdir(DIR, { recursive: true });
  for (const r of data.requests) {
    if (!r || typeof r !== 'object' || !validName(r.name)) continue;
    const colId = String(r.collectionId || ''); // 旧数据：请求对象内带 collectionId 用于确定归属目录
    if (!collections.some((c) => c.id === colId)) continue;
    const id = validId(r.id) ? r.id : uid();
    await writeRequestFile(colId, { ...r, id, name: String(r.name).trim() });
  }
  await fsp.copyFile(FILE, `${FILE}.v2.bak-${Date.now()}`).catch(() => {});
  await writeMeta({ collections });
  return true;
}
// 旧布局 1：collections/<集合名>/collection.json + <请求名>.json
async function migrateDirectories() {
  if (!fs.existsSync(DIR)) return false;
  const entries = await fsp.readdir(DIR, { withFileTypes: true }).catch(() => []);
  const found = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = path.join(DIR, entry.name);
    const meta = await readJson(path.join(dir, 'collection.json'));
    if (!meta) continue;
    found.push({ entry, dir, meta });
  }
  if (!found.length) return false;
  const collections = [];
  const collected = [];
  for (const { entry, dir, meta } of found) {
    const colId = String(meta.id || entry.name);
    collections.push(normalizeCollection({ ...meta, id: colId, name: String(meta.name || entry.name).trim(), parentId: null }));
    const files = await fsp.readdir(dir).catch(() => []);
    for (const file of files) {
      if (!file.endsWith('.json') || file === 'collection.json' || file.includes('.removed-') || file.startsWith('.')) continue;
      const item = await readJson(path.join(dir, file));
      if (!item || typeof item !== 'object') continue;
      collected.push({ colId, item: { ...item, id: validId(item.id) ? item.id : uid(), name: file.slice(0, -5) } });
    }
    // 旧目录整体挪走，随后按新命名重建
    await trashDir(dir, entry.name);
  }
  await writeMeta({ collections });
  for (const { colId, item } of collected) await writeRequestFile(colId, item);
  return true;
}

// 请求文件迁移（旧版本 → v5）：
//   1) 文件名为 uuid 的改为「请求名称.json」
//   2) 文件内容里带有 collectionId 字段的剔除（归属由所在集合目录表达）
async function migrateRequestFiles() {
  const meta = await readMeta();
  let changed = false;
  for (const c of meta.collections) {
    const dir = collectionDir(c.id);
    const files = await fsp.readdir(dir).catch(() => []);
    for (const file of files) {
      if (!file.endsWith('.json') || file.startsWith('.') || file.endsWith('.tmp')) continue;
      const item = await readJson(path.join(dir, file));
      if (!item || typeof item !== 'object' || !validName(item.name)) continue;
      const legacyField = Object.prototype.hasOwnProperty.call(item, 'collectionId');
      const sameName = requestFileBase(item.name) === file.slice(0, -5);
      if (!legacyField && sameName) continue;
      const src = path.join(dir, file);
      const target = await writeRequestFile(c.id, stripCollectionId(item));
      if (target !== src) await fsp.unlink(src).catch(() => {});
      changed = true;
    }
  }
  return changed;
}

// 集合 id 迁移（→ v7）：把 uuid / 旧 id / 纯拼音 id 统一改为「名称拼音首字母 + '-' + 4 位随机字符」；
// 已是新格式（<拼音>-<4位随机>）且前缀与名称一致的保持不变；同目录改名，子集合 parentId 跟随
async function migrateCollectionIds() {
  await backupMeta();
  const meta = await readMeta();
  const oldList = meta.collections.slice().sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const idMap = {};
  const usedIds = new Set();
  const usedSuffixes = new Set();
  for (const c of oldList) {
    const cur = splitCollectionId(c.id);
    if (cur) usedSuffixes.add(cur.suffix);
  }
  for (const c of oldList) {
    const oldId = String(c.id || '').trim();
    const existing = splitCollectionId(oldId);
    const prefix = collectionPinyin(c.name) || (existing ? existing.prefix : '') || 'c';
    // 已有合规的 4 位混合后缀时复用（重命名/迁移不改变随机部分）；否则新生成
    let suffix = existing && isMixedSuffix(existing.suffix) ? existing.suffix : '';
    if (!suffix) {
      for (let i = 0; i < 200; i++) {
        const s = randomIdSuffix();
        if (!usedSuffixes.has(s) && isMixedSuffix(s)) { suffix = s; break; }
      }
      if (!suffix) suffix = randomIdSuffix();
      usedSuffixes.add(suffix);
    }
    let nextId = `${prefix}-${suffix}`;
    if (usedIds.has(nextId)) {
      for (let i = 0; i < 200; i++) {
        const s = randomIdSuffix();
        if (!usedSuffixes.has(s)) { suffix = s; usedSuffixes.add(s); break; }
      }
      nextId = `${prefix}-${suffix}`;
    }
    usedIds.add(nextId);
    idMap[oldId] = nextId;
  }
  // 先重命名目录（旧 id → 新 id），再改写元数据
  for (const c of oldList) {
    const nextId = idMap[c.id];
    if (nextId === c.id) continue;
    const source = collectionDir(c.id);
    const target = collectionDir(nextId);
    if (!fs.existsSync(source)) continue;
    if (fs.existsSync(target)) {
      // 目标目录已有残留：移入 .removed 备份后再迁移，避免数据被覆盖
      await trashDir(target, encodeSegment(nextId));
    }
    if (fs.existsSync(target)) continue;
    await fsp.rename(source, target).catch(() => {});
  }
  const collections = oldList.map((c) => ({
    ...c,
    id: idMap[c.id],
    parentId: c.parentId ? (idMap[c.parentId] || c.parentId) : null,
  }));
  await writeMeta({ collections });
  return collections.length > 0;
}

async function init() {
  await fsp.mkdir(BASE, { recursive: true });
  const cur = await readJson(FILE);
  if (cur && !Array.isArray(cur) && Array.isArray(cur.requests)) {
    await migrateSingleFile(cur);
    await migrateCollectionIds();
    return;
  }
  if (cur && !Array.isArray(cur) && Array.isArray(cur.collections)) {
    await fsp.mkdir(DIR, { recursive: true });
    const ver = Number(cur.version || 1);
    if (ver < VERSION) {
      if (ver < 5) await migrateRequestFiles();
      await migrateCollectionIds();
      await writeMeta({ collections: (await readMeta()).collections });
    }
    return;
  }
  if (await migrateDirectories()) {
    await migrateCollectionIds();
    return;
  }
  if (!cur) await writeMeta(emptyMeta());
  await fsp.mkdir(DIR, { recursive: true });
}

// Settings 切换全局数据目录时同步切换配置文件与集合目录
async function setDir(dir) {
  BASE = dir;
  FILE = path.join(dir, FILE_NAME);
  DIR = path.join(dir, DIR_NAME);
  await init();
}

/* ------------------------------ 集合 ------------------------------ */
async function requestCountOf(collectionId) {
  const files = await fsp.readdir(collectionDir(collectionId)).catch(() => []);
  return files.filter((f) => f.endsWith('.json') && !f.startsWith('.')).length;
}

async function listCollections() {
  const meta = await readMeta();
  const list = meta.collections.slice()
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const counts = await Promise.all(list.map((c) => requestCountOf(c.id)));
  return list.map((c, i) => ({ ...c, requestCount: counts[i] }));
}

async function getCollection(id) {
  const meta = await readMeta();
  const item = meta.collections.find((c) => c.id === id);
  if (!item) throw createError(404, 'NOT_FOUND', `资源不存在: ${id}`);
  return item;
}

async function createCollection(item) {
  return withLock(async () => {
    const meta = await readMeta();
    const name = safeName(item.name);
    const parentId = checkParent(meta, null, item.parentId || null);
    checkSameName(meta, parentId, name);
    // 集合 id = 名称拼音首字母 + 4 位随机字符（如 订单中心 → ddzx-a7k2），全局唯一
    const id = newCollectionId(meta, name);
    const col = {
      id, name, description: String(item.description || ''), parentId,
      createdAt: item.createdAt || now(), updatedAt: item.updatedAt || now(),
    };
    meta.collections.push(col);
    await fsp.mkdir(collectionDir(id), { recursive: true });
    await writeMeta(meta);
    return col;
  });
}

async function updateCollection(id, patch) {
  return withLock(async () => {
    const meta = await readMeta();
    const cur = meta.collections.find((c) => c.id === id);
    if (!cur) throw createError(404, 'NOT_FOUND', `资源不存在: ${id}`);
    const name = patch.name === undefined ? cur.name : safeName(patch.name);
    const parentId = patch.parentId === undefined ? cur.parentId : (patch.parentId || null);
    checkParent(meta, id, parentId);
    checkSameName(meta, parentId, name, id);
    // 重命名时 id 与目录同步更新：拼音前缀随新名称变化，4 位随机后缀保留
    const nextId = name === cur.name ? cur.id : renamedCollectionId(meta, cur, name);
    const next = {
      ...cur,
      id: nextId,
      name,
      description: patch.description === undefined ? cur.description : String(patch.description || ''),
      parentId,
      updatedAt: patch.updatedAt || now(),
    };
    let oldDir = '';
    if (nextId !== id) {
      const target = collectionDir(nextId);
      const source = collectionDir(id);
      if (fs.existsSync(source) && !fs.existsSync(target)) {
        await fsp.mkdir(DIR, { recursive: true });
        await fsp.rename(source, target).catch(() => {});
      } else {
        await fsp.mkdir(target, { recursive: true });
        oldDir = source;
      }
    }
    // 子集合的 parentId 跟随新的集合 id
    meta.collections = meta.collections.map((c) => {
      if (c.id === id) return next;
      if (c.parentId === id) return { ...c, parentId: nextId };
      return c;
    });
    await writeMeta(meta);
    if (oldDir && fs.existsSync(oldDir)) await trashDir(oldDir, encodeSegment(id));
    return next;
  });
}

// 删除集合＝连同子集合及其目录一起移除，旧目录移入 .removed 保留最近 3 份
async function removeCollection(id) {
  return withLock(async () => {
    const meta = await readMeta();
    if (!meta.collections.some((c) => c.id === id)) {
      throw createError(404, 'NOT_FOUND', `资源不存在: ${id}`);
    }
    const ids = descendants(id, meta.collections);
    await backupMeta();
    for (const colId of ids) {
      const dir = collectionDir(colId);
      if (fs.existsSync(dir)) await trashDir(dir, encodeSegment(colId));
    }
    meta.collections = meta.collections.filter((c) => !ids.has(c.id));
    await writeMeta(meta);
    return { deleted: id, descendants: [...ids] };
  });
}

// 导入：清空旧集合目录（移入 .removed 备份），返回旧 id -> 新集合 id 的映射
// 新 id 同样按「名称拼音首字母 + 4 位随机字符」生成（兼容旧导出里带 uuid / 纯拼音的 id）
async function replaceAllCollections(items) {
  return withLock(async () => {
    await backupMeta();
    const meta = await readMeta();
    const idMap = {};
    const collections = [];
    const skipped = [];
    const usedIds = new Set();
    // 第一遍：校验名称、生成新 id、建立旧 id 映射
    const pending = [];
    for (const c of items) {
      if (!c || !validName(c.name)) continue;
      const name = String(c.name).trim();
      const oldId = String(c.id || '').trim();
      let prefix;
      try {
        prefix = safeCollectionPinyin(name);
      } catch (e) {
        skipped.push({ name, reason: e.message });
        continue;
      }
      let id = '';
      for (let i = 0; i < 50; i++) {
        const candidate = `${prefix}-${randomIdSuffix()}`;
        if (!usedIds.has(candidate)) { id = candidate; break; }
      }
      if (!id) {
        skipped.push({ name, reason: `无法生成唯一集合 ID: ${prefix}` });
        continue;
      }
      usedIds.add(id);
      if (oldId && oldId !== id) idMap[oldId] = id;
      pending.push({ c, oldId, name, id });
    }
    // 第二遍：解析 parentId（先映射，未映射到则忽略为顶级）
    const idSet = new Set(pending.map((p) => p.id));
    for (const { c, oldId, name, id } of pending) {
      const rawParent = c.parentId ? String(c.parentId).trim() : '';
      let parentId = null;
      if (rawParent) {
        const mapped = idMap[rawParent] || rawParent;
        if (idSet.has(mapped) && mapped !== id) parentId = mapped;
      }
      collections.push({
        ...c,
        id, name,
        description: String(c.description || ''),
        parentId,
        createdAt: c.createdAt || now(),
        updatedAt: c.updatedAt || c.createdAt || now(),
      });
    }
    // 清空现有集合目录后重建，保证导入不带请求时不会残留旧请求文件
    const oldDirs = (await fsp.readdir(DIR, { withFileTypes: true }).catch(() => []))
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name);
    for (const name of oldDirs) await trashDir(path.join(DIR, name), name);
    meta.collections = collections;
    await fsp.mkdir(DIR, { recursive: true });
    for (const c of collections) await fsp.mkdir(collectionDir(c.id), { recursive: true });
    await writeMeta(meta);
    return { count: collections.length, idMap, skipped };
  });
}

/* ------------------------------ 请求 ------------------------------ */
// 读单个集合目录下的所有请求文件；返回的请求对象不含 collectionId（归属由目录表达）
async function readRequestsOf(collectionId) {
  const dir = collectionDir(collectionId);
  const files = await fsp.readdir(dir).catch(() => []);
  const out = [];
  for (const file of files) {
    if (!file.endsWith('.json') || file.startsWith('.') || file.endsWith('.tmp')) continue;
    const item = await readJson(path.join(dir, file));
    if (item && typeof item === 'object') out.push(stripCollectionId(item));
  }
  return out;
}
function sortRequests(list) {
  return list.slice().sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}

async function listRequests(collectionId) {
  if (collectionId) return sortRequests(await readRequestsOf(String(collectionId)));
  const meta = await readMeta();
  const lists = await Promise.all(meta.collections.map((c) => readRequestsOf(c.id)));
  return sortRequests(lists.flat());
}

// 按请求 id 定位文件：文件名是请求名称，需在集合目录中按文件内容匹配 id
async function locateRequest(id) {
  const meta = await readMeta();
  for (const c of meta.collections) {
    const dir = collectionDir(c.id);
    const files = await fsp.readdir(dir).catch(() => []);
    for (const file of files) {
      if (!file.endsWith('.json') || file.startsWith('.') || file.endsWith('.tmp')) continue;
      const item = await readJson(path.join(dir, file));
      if (item && typeof item === 'object' && item.id === id) {
        return { item: stripCollectionId(item), file: path.join(dir, file), collectionId: c.id };
      }
    }
  }
  return null;
}

async function getRequest(id) {
  const found = await locateRequest(id);
  if (!found) throw createError(404, 'NOT_FOUND', `资源不存在: ${id}`);
  return found.item;
}

// 请求归属集合由参数 collectionId 指定，不写入请求对象
async function createRequest(collectionId, item) {
  return withLock(async () => {
    const meta = await readMeta();
    const colId = String(collectionId || '');
    const col = meta.collections.find((c) => c.id === colId);
    if (!col) throw createError(404, 'NOT_FOUND', `集合不存在: ${colId}`);
    const name = safeName(item.name);
    if (!validId(item.id)) throw createError(400, 'INVALID_ID', '非法请求 ID');
    if (await locateRequest(item.id)) throw createError(409, 'CONFLICT', `请求已存在: ${item.id}`);
    const siblings = await readRequestsOf(col.id);
    if (siblings.some((r) => r.name === name)) {
      throw createError(409, 'CONFLICT', `该集合下已有同名请求: ${name}`);
    }
    const req = stripCollectionId({ ...item, id: item.id, name });
    await writeRequestFile(col.id, req);
    return req;
  });
}

// targetCollectionId 有值表示把请求移动到该集合；请求内容本身不带 collectionId
async function updateRequest(id, patch, targetCollectionId) {
  return withLock(async () => {
    const found = await locateRequest(id);
    if (!found) throw createError(404, 'NOT_FOUND', `资源不存在: ${id}`);
    const meta = await readMeta();
    const cur = found.item;
    const name = patch.name === undefined ? cur.name : safeName(patch.name);
    const col = targetCollectionId === undefined || targetCollectionId === null
      ? found.collectionId : String(targetCollectionId);
    if (!meta.collections.some((c) => c.id === col)) throw createError(404, 'NOT_FOUND', `集合不存在: ${col}`);
    const siblings = await readRequestsOf(col);
    if (siblings.some((r) => r.id !== id && r.name === name)) {
      throw createError(409, 'CONFLICT', `该集合下已有同名请求: ${name}`);
    }
    const next = stripCollectionId({ ...cur, ...patch, id, name, updatedAt: patch.updatedAt || now() });
    const target = await writeRequestFile(col, next);
    // 文件名跟随请求名称；重命名或移动到其他集合后清理旧文件，避免残留重复文件
    if (target !== found.file) await fsp.unlink(found.file).catch(() => {});
    return next;
  });
}

async function removeRequest(id) {
  return withLock(async () => {
    const found = await locateRequest(id);
    if (!found) throw createError(404, 'NOT_FOUND', `资源不存在: ${id}`);
    await fsp.unlink(found.file).catch(() => {});
    return { deleted: id };
  });
}

// 导入：支持两种入参
//   1) Map：{ 集合id: [请求...] }（新格式，请求对象不含 collectionId）
//   2) Array：[请求...]（旧格式，元素带 collectionId）
async function replaceAllRequests(input, idMap = {}) {
  return withLock(async () => {
    const meta = await readMeta();
    const pairs = [];
    if (Array.isArray(input)) {
      for (const r of input) {
        if (r && typeof r === 'object') pairs.push([String(r.collectionId || ''), r]);
      }
    } else if (input && typeof input === 'object') {
      for (const [colId, list] of Object.entries(input)) {
        if (Array.isArray(list)) for (const r of list) if (r && typeof r === 'object') pairs.push([colId, r]);
      }
    }
    let count = 0;
    const seen = new Set();
    for (const [rawCol, r] of pairs) {
      if (!validName(r.name)) continue;
      const name = String(r.name).trim();
      const col = idMap[rawCol] || rawCol;
      if (!meta.collections.some((c) => c.id === col)) continue;
      let id = validId(r.id) && !seen.has(r.id) ? r.id : uid();
      if (seen.has(id)) id = uid();
      const key = `${col}\u0000${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // 同名请求已存在则跳过（按集合去重）
      const existing = await readRequestsOf(col);
      if (existing.some((x) => x.name === name)) continue;
      await fsp.mkdir(collectionDir(col), { recursive: true });
      await writeRequestFile(col, stripCollectionId({ ...r, id, name }));
      count++;
    }
    return count;
  });
}

module.exports = {
  init,
  setDir,
  listCollections,
  getCollection,
  createCollection,
  updateCollection,
  removeCollection,
  replaceAllCollections,
  listRequests,
  getRequest,
  createRequest,
  updateRequest,
  removeRequest,
  replaceAllRequests,
};
