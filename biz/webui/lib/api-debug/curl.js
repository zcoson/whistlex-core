// 把 cURL 命令还原成 API 调试的请求结构。
// 与前端 apidebug/app.js 的 parseCurl 保持同一套 shell 词法与字段映射，
// 供 Network 右键「Save to API」直接把抓包生成的 cURL 存进集合。

function curlTokens(text) {
  const tokens = [];
  let cur = '', quote = '', started = false;
  const push = () => { if (started) { tokens.push(cur); cur = ''; started = false; } };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) { quote = ''; continue; }
      if (quote === '"' && ch === '\\' && i + 1 < text.length && /["\\$`]/.test(text[i + 1])) { cur += text[++i]; started = true; continue; }
      cur += ch; started = true; continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; started = true; continue; }
    if (ch === '\\') {
      if (text[i + 1] === '\n') { i++; continue; }
      if (i + 1 < text.length) { cur += text[++i]; started = true; }
      continue;
    }
    if (/\s/.test(ch)) { push(); continue; }
    cur += ch; started = true;
  }
  push();
  return tokens;
}

function splitQueryPairs(text) {
  const dec = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { return s; } };
  return String(text).split('&').filter(Boolean).map((part) => {
    const i = part.indexOf('=');
    return { key: i < 0 ? dec(part) : dec(part.slice(0, i)), value: i < 0 ? '' : dec(part.slice(i + 1)), enabled: true };
  });
}

function kvField(text) {
  const i = String(text).indexOf('=');
  return { key: i < 0 ? text : text.slice(0, i), value: i < 0 ? '' : text.slice(i + 1), enabled: true, type: 'text' };
}

function emptyBody(mode = 'none') {
  if (mode === 'json' || mode === 'text' || mode === 'raw') return { mode, content: '' };
  if (mode === 'urlencoded' || mode === 'form-data') return { mode, fields: [] };
  return { mode: 'none' };
}

function parseCurl(text) {
  const queue = curlTokens(String(text || '').trim());
  if (!queue.length) throw Object.assign(new Error('请粘贴 cURL 命令'), { status: 400, code: 'BAD_REQUEST' });
  if (/^curl$/i.test(queue[0])) queue.shift();
  const raw = { method: '', url: '', headers: [], data: [], urlencoded: [], form: [], user: '' };
  const nextVal = () => (queue.length ? queue.shift() : '');
  while (queue.length) {
    const t = queue.shift();
    if (t === '-X' || t === '--request') raw.method = nextVal();
    else if (t === '-H' || t === '--header') raw.headers.push(nextVal());
    else if (t === '--url') raw.url = nextVal();
    else if (t === '-A' || t === '--user-agent') raw.headers.push('User-Agent: ' + nextVal());
    else if (t === '-b' || t === '--cookie') raw.headers.push('Cookie: ' + nextVal());
    else if (t === '-e' || t === '--referer') raw.headers.push('Referer: ' + nextVal());
    else if (t === '--data-urlencode') raw.urlencoded.push(nextVal());
    else if (t === '-F' || t === '--form') raw.form.push(nextVal());
    else if (['-d', '--data', '--data-raw', '--data-binary', '--data-ascii'].includes(t)) raw.data.push(nextVal());
    else if (t === '-u' || t === '--user') raw.user = nextVal();
    else if (t === '-I' || t === '--head') raw.method = 'HEAD';
    else if (['-o', '--output', '--connect-timeout', '--max-time', '--retry', '-w', '--write-out'].includes(t)) nextVal();
    else if (/^-\S/.test(t)) { /* 其余开关（-L / -k / -s / --compressed 等）忽略 */ }
    else if (!raw.url) raw.url = t;
  }
  if (!raw.url) throw Object.assign(new Error('cURL 命令里没找到 URL'), { status: 400, code: 'BAD_REQUEST' });

  const headerObj = {};
  for (const h of raw.headers) {
    const i = h.indexOf(':');
    if (i > 0) headerObj[h.slice(0, i).trim()] = h.slice(i + 1).trim();
  }
  const hasHeader = (name) => Object.keys(headerObj).some((k) => k.toLowerCase() === name);
  const ctKey = Object.keys(headerObj).find((k) => k.toLowerCase() === 'content-type');
  const ct = ctKey ? headerObj[ctKey] : '';
  if (raw.user && !hasHeader('authorization')) {
    raw.headers.push('Authorization: Basic ' + Buffer.from(raw.user, 'utf8').toString('base64'));
  }

  let body = emptyBody('none');
  if (raw.form.length) {
    body = emptyBody('form-data'); body.fields = raw.form.map(kvField);
  } else if (raw.urlencoded.length) {
    body = emptyBody('urlencoded'); body.fields = raw.urlencoded.map(kvField);
  } else if (raw.data.length) {
    const content = raw.data.join('&');
    if (/json/i.test(ct)) { body = emptyBody('json'); body.content = content; }
    else if (/x-www-form-urlencoded/i.test(ct) || (!ct && /=/.test(content))) {
      body = emptyBody('urlencoded'); body.fields = splitQueryPairs(content);
    } else { body = emptyBody('raw'); body.content = content; }
  }

  let url = raw.url, params = [], name = '导入请求';
  try {
    const u = new URL(raw.url);
    params = Array.from(u.searchParams.entries()).map(([key, value]) => ({ key, value, enabled: true }));
    u.search = '';
    url = u.toString();
    name = (u.pathname.split('/').filter(Boolean).pop() || u.hostname).slice(0, 40);
  } catch (e) { /* 非法 URL 原样保留，由 isValidRequestUrl 报错 */ }
  return {
    method: (raw.method || (body.mode !== 'none' ? 'POST' : 'GET')).toUpperCase(),
    url, params, body, name, headers: raw.headers.join('\n'),
  };
}

module.exports = { parseCurl };
