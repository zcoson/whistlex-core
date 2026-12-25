// 请求参数与请求体的统一描述、规范化与物化。
// 前端以结构化 JSON 提交，后端在真正发请求前转换成 HTTP body 与 Content-Type。
const crypto = require('crypto');

const BODY_MODES = ['none', 'json', 'text', 'raw', 'form-data', 'urlencoded', 'file'];
const DEFAULT_CONTENT_TYPE = {
  json: 'application/json',
  text: 'text/plain',
  file: 'application/octet-stream',
};

function normalizePairs(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => p && typeof p === 'object')
    .map((p) => {
      const out = {
        key: String(p.key ?? '').trim(),
        value: typeof p.value === 'string' ? p.value : String(p.value ?? ''),
        enabled: p.enabled !== false,
      };
      // 备注仅用于前端表格展示说明，不参与发送；空备注不落盘
      const remark = String(p.remark ?? '').trim();
      if (remark) out.remark = remark;
      return out;
    })
    .filter((p) => p.key);
}

function normalizeBody(body, mode) {
  const fallbackMode = BODY_MODES.includes(mode) ? mode : 'raw';
  if (typeof body === 'string') return { mode: fallbackMode === 'none' ? 'raw' : fallbackMode, content: body };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { mode: 'none' };
  const m = BODY_MODES.includes(body.mode) ? body.mode : fallbackMode;
  const out = { mode: m };
  if (m === 'json' || m === 'text' || m === 'raw') {
    out.content = typeof body.content === 'string' ? body.content : '';
  } else if (m === 'urlencoded' || m === 'form-data') {
    const raw = Array.isArray(body.fields) ? body.fields : [];
    out.fields = raw
      .filter((f) => f && typeof f === 'object' && String(f.key ?? '').trim())
      .map((f) => {
        const out = {
          key: String(f.key).trim(),
          value: typeof f.value === 'string' ? f.value : String(f.value ?? ''),
          enabled: f.enabled !== false,
          type: f.type === 'file' ? 'file' : 'text',
          fileName: String(f.fileName || f.name || ''),
          contentType: String(f.contentType || ''),
          content: typeof f.content === 'string' ? f.content : '',
        };
        // 备注仅用于前端表格展示说明，不参与发送；空备注不落盘
        const remark = String(f.remark ?? '').trim();
        if (remark) out.remark = remark;
        return out;
      });
  } else if (m === 'file') {
    out.fileName = String(body.fileName || body.name || 'file');
    out.contentType = String(body.contentType || '');
    out.content = typeof body.content === 'string' ? body.content : '';
  }
  return out;
}

function applyParams(url, params) {
  const active = normalizePairs(params).filter((p) => p.enabled);
  if (!active.length) return url;
  const u = new URL(url);
  for (const p of active) u.searchParams.append(p.key, p.value);
  return u.toString();
}

/**
 * 把结构化 body 转成可发送的 data 与需要补充的 headers。
 * @param {object} body normalizeBody 的输出
 * @param {number} limit 最大字节数
 * @returns {{data: Buffer|string|null, headers: object, historyBody: string}}
 */
function materialize(body, limit) {
  const b = normalizeBody(body);
  if (b.mode === 'none') return { data: null, headers: {}, historyBody: '' };

  let data = null;
  const headers = {};
  let historyBody = '';

  if (b.mode === 'json' || b.mode === 'text' || b.mode === 'raw') {
    data = b.content;
    historyBody = b.content;
    if (DEFAULT_CONTENT_TYPE[b.mode]) headers['Content-Type'] = DEFAULT_CONTENT_TYPE[b.mode];
  } else if (b.mode === 'urlencoded') {
    const usp = new URLSearchParams();
    for (const f of (b.fields || []).filter((x) => x.enabled)) usp.append(f.key, f.value);
    data = usp.toString();
    historyBody = data;
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  } else if (b.mode === 'form-data') {
    const boundary = `----WhistleApiDebug${crypto.randomBytes(12).toString('hex')}`;
    const parts = [];
    const names = [];
    for (const f of (b.fields || []).filter((x) => x.enabled)) {
      const name = String(f.key).replace(/["\r\n]/g, '');
      let head = `--${boundary}\r\nContent-Disposition: form-data; name="${name}"`;
      if (f.type === 'file') {
        const fileName = String(f.fileName || 'file').replace(/["\r\n]/g, '');
        head += `; filename="${fileName}"\r\nContent-Type: ${f.contentType || 'application/octet-stream'}\r\n\r\n`;
        parts.push(Buffer.from(head, 'utf8'), Buffer.from(f.content || '', 'base64'), Buffer.from('\r\n', 'utf8'));
        names.push(`${name}=<${fileName}>`);
      } else {
        head += '\r\n\r\n';
        parts.push(Buffer.from(head, 'utf8'), Buffer.from(String(f.value), 'utf8'), Buffer.from('\r\n', 'utf8'));
        names.push(`${name}=${f.value}`);
      }
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
    data = Buffer.concat(parts);
    historyBody = `[form-data] ${names.join(', ')}`;
    headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`;
  } else if (b.mode === 'file') {
    data = Buffer.from(b.content || '', 'base64');
    historyBody = `[file] ${b.fileName} (${data.length}B)`;
    headers['Content-Type'] = b.contentType || DEFAULT_CONTENT_TYPE.file;
  }

  const size = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data || ''), 'utf8');
  if (size > limit) {
    const err = new Error(`请求体超过上限 ${limit} 字节`);
    err.status = 400;
    err.code = 'BODY_TOO_LARGE';
    throw err;
  }
  return { data, headers, historyBody };
}

module.exports = { BODY_MODES, normalizePairs, normalizeBody, applyParams, materialize };
