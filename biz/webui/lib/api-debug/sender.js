// whistle 本身不依赖 undici：优先使用可选依赖，否则降级到 Node 内置 fetch（Node >= 18）
let undici = null;
try {
  undici = require('undici');
} catch (e) {}
const doFetch = (undici && undici.fetch) || globalThis.fetch;
const ProxyAgent = undici && undici.ProxyAgent;
const config = require('./config');
const storage = require('./storage');
const bodyUtil = require('./body');
const { uid, now, isValidUrl, hasVarPlaceholder, createError } = require('./util');

const agents = new Map();
function getAgent(proxy) {
  if (!ProxyAgent) return null;
  if (!agents.has(proxy)) agents.set(proxy, new ProxyAgent(proxy));
  return agents.get(proxy);
}

// 分块读取，避免大响应体把内存打满
async function readBody(stream, limit) {
  if (!stream) return { body: '', size: 0, truncated: false };
  const chunks = [];
  let size = 0;
  let truncated = false;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) {
      chunks.push(chunk.subarray(0, Math.max(0, limit - (size - chunk.length))));
      truncated = true;
      break;
    }
    chunks.push(chunk);
  }
  return { body: Buffer.concat(chunks).toString('utf8'), size, truncated };
}

/**
 * 发送一次请求并落历史。
 * @param {{method?:string,url:string,headers?:object,body?:string}} raw
 * @returns {Promise<object>} 历史记录
 */
async function send(raw) {
  const params = bodyUtil.normalizePairs(raw.params);
  const bodySpec = bodyUtil.normalizeBody(raw.body, raw.bodyMode);
  const rawUrl = String(raw.url || '').trim();
  if (hasVarPlaceholder(rawUrl)) throw createError(400, 'UNRESOLVED_VAR', 'URL 中存在未解析的环境变量，请检查当前环境的变量配置');
  if (!isValidUrl(rawUrl)) throw createError(400, 'INVALID_URL', '仅支持 http:// 或 https:// 开头的合法 URL');
  if (!/^[A-Z]+$/.test(String(raw.method || 'GET').toUpperCase())) throw createError(400, 'INVALID_METHOD', '非法 HTTP 方法');

  const materialized = bodyUtil.materialize(bodySpec, config.maxBodySize);
  // 用户在 Headers 里显式设置的 Content-Type 优先于按 body 类型推导的默认值
  const headers = { ...materialized.headers, ...(raw.headers && typeof raw.headers === 'object' ? raw.headers : {}) };
  const request = {
    method: String(raw.method || 'GET').toUpperCase(),
    url: bodyUtil.applyParams(String(raw.url).trim(), params),
    headers,
    params,
    bodyMode: bodySpec.mode,
    body: materialized.historyBody,
  };

  const started = Date.now();
  const at = now();
  let response = { status: 0, statusText: '', headers: {}, body: '', size: 0, truncated: false };
  let error = null;

  const proxy = config.whistleProxy;
  try {
    const options = {
      method: request.method,
      headers: request.headers,
      signal: AbortSignal.timeout(config.requestTimeout),
    };
    if (!['GET', 'HEAD'].includes(request.method)) {
      const data = materialized.data;
      if (data !== null && data !== undefined && data !== '') options.body = data;
    }
    if (proxy) {
      options.dispatcher = getAgent(proxy);
      // 未安装 undici 时无法走代理，明确告知而不是静默直连
      if (!options.dispatcher) throw createError(400, 'PROXY_UNAVAILABLE', '当前环境缺少 undici，无法使用代理');
    }

    const res = await doFetch(request.url, options);
    const payload = await readBody(res.body, config.maxBodySize);
    response = {
      status: res.status,
      statusText: res.statusText,
      headers: Object.fromEntries(res.headers.entries()),
      body: payload.body,
      size: payload.size,
      truncated: payload.truncated,
    };
  } catch (err) {
    error = err.name === 'TimeoutError' || err.name === 'AbortError' ? '请求超时' : err.message || String(err);
    response = { ...response, statusText: 'NETWORK_FAIL', body: error };
  }

  const record = {
    id: uid(),
    at,
    request,
    response: { ...response, duration: Date.now() - started },
    proxy: proxy || null,
    error,
  };

  await storage.update('history', (list) => [record, ...list].slice(0, config.maxHistory));
  return record;
}

module.exports = { send };
