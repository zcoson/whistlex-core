const crypto = require('crypto');

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

function safeJsonParse(text, fallback) {
  if (typeof text !== 'string' || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

// whistle 风格的 key: value 行文本 -> header 对象
function parseHeaders(text) {
  const result = {};
  if (typeof text !== 'string') return result;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf(':');
    if (idx < 1) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = trimmed.slice(idx + 1).trim();
    if (key) result[key] = value;
  }
  return result;
}

function isValidUrl(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return false;
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

// 环境变量占位符：{{key}} 或 <<key>>
const VAR_PLACEHOLDER_RE = /\{\{\s*[\w.-]+\s*\}\}|<<\s*[\w.-]+\s*>>/g;

function hasVarPlaceholder(text) {
  VAR_PLACEHOLDER_RE.lastIndex = 0;
  return VAR_PLACEHOLDER_RE.test(String(text ?? ''));
}

// 保存请求时的 URL 校验：占位符原样落盘（如 {{baseUrl}}/users、https://{{host}}/x），
// 把占位符填成合法示例值后再按严格规则校验；非法且不含占位符的 URL 仍拒绝。
function isValidRequestUrl(url) {
  const s = String(url ?? '').trim();
  if (!s) return false;
  if (isValidUrl(s)) return true;
  if (!hasVarPlaceholder(s)) return false;
  // 依次用字符串/数字示例值填充：域名、路径、端口位置的占位符都能被 URL 解析器接受
  for (const fill of ['example', '1']) {
    const filled = s.replace(VAR_PLACEHOLDER_RE, fill);
    const candidate = /^https?:\/\//i.test(filled) ? filled : `https://${filled}`;
    if (isValidUrl(candidate)) return true;
  }
  return false;
}

function createError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

// 包装 async 路由，统一交给 Express 错误中间件
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = {
  uid,
  now,
  safeJsonParse,
  parseHeaders,
  isValidUrl,
  hasVarPlaceholder,
  isValidRequestUrl,
  createError,
  wrap,
};
