const express = require('express');
const bodyParser = require('body-parser');
const config = require('./config');
const storage = require('./storage');
const collectionStore = require('./collectionStore');
const sender = require('./sender');
const bodyUtil = require('./body');
const { parseCurl } = require('./curl');
const { uid, now, isValidRequestUrl, createError, wrap, parseHeaders } = require('./util');

const router = express.Router();

// 与 whistle WebUI 同源部署，跨域策略由 whistle 统一接管，此处不额外放行
// 导入全量数据（含请求的多条响应示例）可能较大；发送请求体本身仍受 config.maxBodySize 约束
router.use(bodyParser.json({ limit: '32mb' }));

// whistle-api 的 index.js 原本在启动时调用 storage.init()，集成后由路由自身保证
const ready = Promise.all([storage.init(), collectionStore.init()]);
router.use((req, res, next) => ready.then(() => next(), next));

// 导出/导入涵盖的仓库：集合配置（单文件）+ 各集合目录下的请求（按集合分组）+ 常规 3 个单文件仓库

function findOr404(list, id) {
  const item = list.find((x) => x.id === id);
  if (!item) throw createError(404, 'NOT_FOUND', `资源不存在: ${id}`);
  return item;
}

function requireFields(body, fields) {
  for (const field of fields) {
    if (body[field] === undefined || body[field] === null || String(body[field]).trim() === '') {
      throw createError(400, 'MISSING_FIELD', `缺少必填字段: ${field}`);
    }
  }
}

// 一个请求可以保存多条「返回数据」（如 成功 / 失败），点击时回放
function normalizeResponses(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 50).map((r) => ({
    id: r && r.id ? String(r.id) : uid(),
    name: (String((r && r.name) || '响应').trim().slice(0, 60) || '响应'),
    status: Number((r && r.status) || 0),
    statusText: String((r && r.statusText) || ''),
    headers: r && r.headers && typeof r.headers === 'object' && !Array.isArray(r.headers) ? r.headers : {},
    body: String((r && r.body) ?? '').slice(0, config.maxBodySize),
    size: Number((r && r.size) || 0),
    duration: Number((r && r.duration) || 0),
    createdAt: (r && r.createdAt) || now(),
  }));
}

function normalizeRequest(input) {
  const headers = input.headers && typeof input.headers === 'object' && !Array.isArray(input.headers)
    ? input.headers
    : parseHeaders(input.headers);
  const out = {
    method: String(input.method || 'GET').toUpperCase(),
    url: String(input.url || '').trim(),
    headers,
    params: bodyUtil.normalizePairs(input.params),
    body: bodyUtil.normalizeBody(input.body, input.bodyMode),
  };
  // 请求头备注：{ 头名: 备注 }，仅作表格说明展示，不随请求发送；
  // 入参未携带该字段时保持原值（如仅更新 responses 的局部保存），携带时按新值覆盖
  if (input.headerRemarks !== undefined) {
    const headerRemarks = {};
    if (input.headerRemarks && typeof input.headerRemarks === 'object' && !Array.isArray(input.headerRemarks)) {
      for (const [k, v] of Object.entries(input.headerRemarks)) {
        const key = String(k || '').trim();
        const remark = String(v ?? '').trim();
        if (key && remark) headerRemarks[key] = remark;
      }
    }
    out.headerRemarks = headerRemarks;
  }
  return out;
}

/* ------------------------------ 元信息 ------------------------------ */
router.get('/health', (req, res) => res.json({
  ok: true, name: config.name, version: config.version,
  dataDir: config.getDataDir(), whistleProxy: config.whistleProxy || null, time: now(),
}));

// 数据保存目录统一由 /cgi-bin/global-settings 管理，此处不再提供独立设置接口
router.get('/config', (req, res) => res.json({
  requestTimeout: config.requestTimeout,
  maxBodySize: config.maxBodySize,
  maxHistory: config.maxHistory,
  whistleProxy: config.whistleProxy || null,
  bodyModes: bodyUtil.BODY_MODES,
}));

/* ------------------------------ 环境变量 ------------------------------ */
router.get('/environments', wrap(async (req, res) => res.json(await storage.read('environments'))));

router.post('/environments', wrap(async (req, res) => {
  requireFields(req.body, ['name']);
  const item = {
    id: uid(), name: String(req.body.name).trim(),
    variables: bodyUtil.normalizePairs(req.body.variables),
    createdAt: now(), updatedAt: now(),
  };
  await storage.update('environments', (list) => [...list, item]);
  res.status(201).json(item);
}));

router.put('/environments/:id', wrap(async (req, res) => {
  let updated;
  await storage.update('environments', (list) => {
    const item = findOr404(list, req.params.id);
    updated = {
      ...item,
      name: req.body.name === undefined ? item.name : String(req.body.name).trim(),
      variables: req.body.variables === undefined ? item.variables : bodyUtil.normalizePairs(req.body.variables),
      id: item.id, updatedAt: now(),
    };
    return list.map((x) => (x.id === item.id ? updated : x));
  });
  res.json(updated);
}));

router.delete('/environments/:id', wrap(async (req, res) => {
  await storage.update('environments', (list) => list.filter((x) => x.id !== req.params.id));
  res.json({ deleted: req.params.id });
}));

/* ------------------------------ 集合（配置单文件 + 每集合一个请求目录） ------------------------------ */
// 列表只返回集合元数据与该集合目录下的请求文件数量，不读取请求文件内容
router.get('/collections', wrap(async (req, res) => {
  res.json(await collectionStore.listCollections());
}));

router.post('/collections', wrap(async (req, res) => {
  requireFields(req.body, ['name']);
  const item = await collectionStore.createCollection({
    name: String(req.body.name).trim(), description: String(req.body.description || ''),
    parentId: req.body.parentId || null,
    createdAt: now(), updatedAt: now(),
  });
  res.status(201).json(item);
}));

router.put('/collections/:id', wrap(async (req, res) => {
  res.json(await collectionStore.updateCollection(req.params.id, { ...req.body, updatedAt: now() }));
}));

router.delete('/collections/:id', wrap(async (req, res) => {
  res.json(await collectionStore.removeCollection(req.params.id));
}));

/* ------------------------------ 请求（每个集合一个目录，1 个请求 1 个文件） ------------------------------ */
// 请求对象本身不保存 collectionId：归属由所在集合目录决定；新建/移动时用查询参数 ?collectionId= 指定目标集合
// 展开集合时按 collectionId 读取该集合目录下的所有请求文件
router.get('/requests', wrap(async (req, res) => {
  res.json(await collectionStore.listRequests(req.query.collectionId));
}));

router.get('/requests/:id', wrap(async (req, res) => {
  res.json(await collectionStore.getRequest(req.params.id));
}));

router.post('/requests', wrap(async (req, res) => {
  const collectionId = String(req.query.collectionId || '');
  if (!collectionId) throw createError(400, 'MISSING_FIELD', '缺少必填字段: collectionId');
  requireFields(req.body, ['name', 'url']);
  const item = {
    id: uid(), name: String(req.body.name).trim(),
    ...normalizeRequest(req.body), responses: normalizeResponses(req.body.responses),
    createdAt: now(), updatedAt: now(),
  };
  if (!isValidRequestUrl(item.url)) throw createError(400, 'INVALID_URL', '仅支持 http:// 或 https:// 开头的合法 URL（可含 {{变量}} 占位符）');
  res.status(201).json(await collectionStore.createRequest(collectionId, item));
}));

router.put('/requests/:id', wrap(async (req, res) => {
  const item = await collectionStore.getRequest(req.params.id);
  const body = { ...(req.body || {}) };
  const targetCollectionId = req.query.collectionId || body.collectionId || undefined;
  delete body.collectionId;
  const updated = {
    ...item, ...body, ...normalizeRequest({ ...item, ...body }),
    id: item.id, updatedAt: now(),
  };
  if (body.responses !== undefined) updated.responses = normalizeResponses(body.responses);
  if (!isValidRequestUrl(updated.url)) throw createError(400, 'INVALID_URL', '非法 URL（可含 {{变量}} 占位符）');
  res.json(await collectionStore.updateRequest(item.id, updated, targetCollectionId));
}));

router.delete('/requests/:id', wrap(async (req, res) => {
  res.json(await collectionStore.removeRequest(req.params.id));
}));

// Network 右键「Save to API」：把抓包生成的 cURL 与返回内容解析后存入指定集合
// 目标集合通过查询参数 ?collectionId= 指定（兼容旧调用方放在 body.collectionId）
router.post('/import-curl', wrap(async (req, res) => {
  const body = req.body || {};
  const collectionId = String(req.query.collectionId || body.collectionId || '');
  requireFields(body, ['curl']);
  if (!collectionId) throw createError(400, 'MISSING_FIELD', '缺少必填字段: collectionId');
  const parsed = parseCurl(body.curl);
  // Network 抓包的返回内容一并存为该请求的「返回数据」示例，打开请求即可回放
  const responses = normalizeResponses(body.responses || (body.response ? [body.response] : []));
  const item = {
    id: uid(),
    name: String(body.name || parsed.name).trim(),
    ...normalizeRequest(parsed), responses,
    createdAt: now(), updatedAt: now(),
  };
  if (!isValidRequestUrl(item.url)) throw createError(400, 'INVALID_URL', '仅支持 http:// 或 https:// 开头的合法 URL');
  res.status(201).json(await collectionStore.createRequest(collectionId, item));
}));

/* ------------------------------ 发送 / 历史 ------------------------------ */
router.post('/send', wrap(async (req, res) => {
  requireFields(req.body, ['url']);
  res.json(await sender.send(normalizeRequest(req.body)));
}));

// 历史可能保留 500 条，每条响应体上限 maxBodySize；列表接口只返回展示所需字段，
// 点击具体历史项时再走 /history/:id 取完整记录（含响应体）用于回放。
function summarizeHistory(h) {
  const resp = h.response || {};
  return { ...h, response: { ...resp, body: '' } };
}

router.get('/history', wrap(async (req, res) => {
  const n = Number(req.query.limit);
  const limit = Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), config.maxHistory) : config.maxHistory;
  res.json((await storage.read('history')).slice(0, limit).map(summarizeHistory));
}));

router.get('/history/:id', wrap(async (req, res) => {
  res.json(findOr404(await storage.read('history'), req.params.id));
}));

router.delete('/history', wrap(async (req, res) => {
  await storage.update('history', () => []);
  res.json({ cleared: true });
}));

/* ------------------------------ 导入 / 导出 ------------------------------ */
router.get('/export', wrap(async (req, res) => {
  const collections = await collectionStore.listCollections();
  // 请求不含 collectionId，导出时按所属集合分组（键为集合 id）
  const requestsByCollection = {};
  for (const c of collections) {
    requestsByCollection[c.id] = await collectionStore.listRequests(c.id);
  }
  const out = { collections, requestsByCollection };
  for (const name of storage.FILES) out[name] = await storage.read(name);
  res.set('Content-Disposition', 'attachment; filename="whistle-api-export.json"');
  res.json({ exportedAt: now(), ...out });
}));

router.post('/import', wrap(async (req, res) => {
  const payload = req.body || {};
  const imported = {};
  let idMap = {};
  if (Array.isArray(payload.collections)) {
    const result = await collectionStore.replaceAllCollections(payload.collections);
    imported.collections = result.count;
    if (result.skipped && result.skipped.length) imported.skippedCollections = result.skipped;
    idMap = result.idMap;
  }
  // 新格式：requestsByCollection（{ 集合id: 请求数组 }）；兼容旧格式：requests 数组（元素带 collectionId）
  if (payload.requestsByCollection && typeof payload.requestsByCollection === 'object') {
    imported.requests = await collectionStore.replaceAllRequests(payload.requestsByCollection, idMap);
  } else if (Array.isArray(payload.requests)) {
    imported.requests = await collectionStore.replaceAllRequests(payload.requests, idMap);
  }
  for (const name of storage.FILES) {
    if (!Array.isArray(payload[name])) continue;
    await storage.write(name, payload[name]);
    imported[name] = payload[name].length;
  }
  res.json({ imported });
}));

/* ------------------------------ 错误处理 ------------------------------ */
router.use((req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `接口不存在: ${req.method} ${req.path}` } });
});

router.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status === 500) console.error('[error]', err);
  res.status(status).json({
    error: {
      code: err.code || (status === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST'),
      message: status === 500 ? '服务内部错误' : err.message,
    },
  });
});

module.exports = router;
