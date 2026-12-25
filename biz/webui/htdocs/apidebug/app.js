// 「API调试」面板逻辑：由 src/js/apidebug.js 加载，挂载到 WebUI 的容器节点（非 iframe）。
window.mountApidebug = function (root) {
  var TEMPLATE = `
  <div class="layout">
    <aside class="sidebar">
      <div class="tabs" id="side-tabs">
        <button class="tab active" data-tab="collections">集合</button>
        <button class="tab" data-tab="environments">环境</button>
        <button class="tab" data-tab="history">历史</button>
      </div>
      <div class="side-body" id="side-body"></div>
    </aside>

    <main class="content">
      <section class="pane request-pane">
        <div class="panel-title">
          请求
          <span id="current-name" class="meta"></span>
          <select id="env-select" class="env-select" title="当前请求选用的环境（只能选一个）"></select>
        </div>
        <div id="save-box" class="save-box">
          <input id="save-name" placeholder="请求名称">
          <select id="save-collection"></select>
          <button id="save-confirm" class="btn btn-primary">确认保存</button>
        </div>
        <div class="request-bar">
          <select id="method">
            <option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option>
            <option>DELETE</option><option>HEAD</option><option>OPTIONS</option>
          </select>
          <input id="url" type="text" placeholder="https://example.com/api/users  （支持 {{变量}} 或 <<变量>>）" autocomplete="off">
          <button id="send" class="btn btn-primary">发送</button>
        </div>
        <div class="tabs sub-tabs" id="req-tabs">
          <button class="tab active" data-req-tab="params">Params</button>
          <button class="tab" data-req-tab="body">Body</button>
          <button class="tab" data-req-tab="headers">Headers</button>
        </div>
        <div id="req-panels">
          <div class="req-panel" data-panel="params"><div class="kv" data-kv="params" id="params-kv"></div></div>
          <div class="req-panel hidden" data-panel="body">
            <div class="body-bar">
              <select id="body-mode">
                <option value="none">无</option>
                <option value="json">json</option>
                <option value="text">text</option>
                <option value="raw">raw</option>
                <option value="form-data">form-data</option>
                <option value="urlencoded">urlencode</option>
                <option value="file">文件</option>
              </select>
              <span id="body-hint" class="meta"></span>
            </div>
            <div id="body-editor"></div>
          </div>
          <div class="req-panel hidden" data-panel="headers"><div class="kv" data-kv="headers" id="headers-kv"></div></div>
        </div>
      </section>

      <section class="pane response-pane">
        <div class="panel-title">
          响应
          <span id="meta" class="meta"></span>
          <button id="copy-response" class="btn btn-mini">复制</button>
        </div>
        <div class="tabs sub-tabs" id="res-tabs">
          <button class="tab active" data-res-tab="body">Body</button>
          <button class="tab" data-res-tab="headers">Headers</button>
        </div>
        <div id="res-examples" class="res-examples hidden"></div>
        <pre id="response-body" class="response-view">尚未发送请求</pre>
      </section>

      <section class="pane env-pane hidden" id="env-pane">
        <div class="panel-title">
          环境变量
          <span id="env-pane-name" class="meta"></span>
          <button id="env-pane-save" class="btn btn-mini btn-primary" data-action="env-save">保存变量</button>
        </div>
        <div id="env-pane-body" class="env-pane-body"></div>
        <div class="env-tip">在 URL / Params / Headers / Body 中用 {{key}} 或 &lt;&lt;key&gt;&gt; 引用变量<br>多个已启用配置的变量会合并，请求下拉所选的环境优先</div>
      </section>
    </main>
  </div>

  <div id="toast" class="toast hidden"></div>`;

  root.innerHTML = TEMPLATE;

  const $ = (id) => root.querySelector('#' + id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const BODY_HINTS = {
    none: '不发送请求体', json: 'Content-Type: application/json', text: 'Content-Type: text/plain',
    raw: '纯文本，不自动设置 Content-Type', 'form-data': 'multipart/form-data，支持文本与文件字段',
    urlencoded: 'application/x-www-form-urlencoded', file: '二进制文件作为整个请求体',
  };

  const state = {
    // collections 是集合配置（含层级与目录内请求数量）；requests 为已展开集合目录下的请求缓存
    collections: [], requests: [], colReqs: {}, environments: [], history: [],
    sideTab: 'collections', reqTab: 'params', resTab: 'body',
    // 请求面板里选用的当前环境（单选）
    envId: localStorage.getItem('wApidebugEnvId') || '',
    // 可同时启用多个环境配置；兼容旧版单环境 wApidebugEnvId（首次载入时迁移）
    envIds: (() => {
      try {
        const raw = localStorage.getItem('wApidebugEnvIds');
        if (raw !== null) {
          const list = JSON.parse(raw);
          if (Array.isArray(list)) return list.filter((x) => typeof x === 'string');
        }
      } catch (e) { /* 忽略坏数据 */ }
      const old = localStorage.getItem('wApidebugEnvId');
      return old ? [old] : [];
    })(),
    editEnvVars: [], activeEnvId: '', showNewCollection: false, showNewEnv: false,
    collapsed: (() => { try { return JSON.parse(localStorage.getItem('wApidebugCollapsed') || '{}') || {}; } catch (e) { return {}; } })(),
    curlPanel: '', editColId: '', editEnvNameId: '', editReqId: '', newCollectionParentId: '', kvImport: '', kvImportText: '', lastUrlQuery: '',
    exampleId: '', examplePanel: false,
    // 当前编辑请求所在的集合 id（请求对象本身不带 collectionId）
    curColId: '',
    current: { method: 'GET', url: '', headers: '', params: [], body: { mode: 'none' } },
    params: [], headers: [], body: { mode: 'none' },
    response: null,
  };

  let confirmState = null;
  function toast(msg, isError = false) {
    const el = $('toast');
    el.textContent = msg;
    el.className = `toast${isError ? ' error' : ''}`;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.add('hidden'), 2600);
  }
  // 不用 confirm()/prompt()（在某些嵌入预览里会被拦截），改为按钮二次点击确认
  function needConfirm(el, label = '确认删除?') {
    if (confirmState && confirmState.el === el) {
      el.textContent = confirmState.label;
      el.classList.remove('confirm');
      confirmState = null;
      return true;
    }
    if (confirmState) {
      confirmState.el.textContent = confirmState.label;
      confirmState.el.classList.remove('confirm');
    }
    confirmState = { el, label: el.textContent };
    el.textContent = label;
    el.classList.add('confirm');
    setTimeout(() => {
      if (confirmState && confirmState.el === el) {
        el.textContent = confirmState.label;
        el.classList.remove('confirm');
        confirmState = null;
      }
    }, 3000);
    return false;
  }

  function parseHeaderText(text) {
    const result = {};
    for (const line of String(text || '').split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const i = t.indexOf(':');
      if (i > 0) result[t.slice(0, i).trim()] = t.slice(i + 1).trim();
    }
    return result;
  }
  function stringifyHeaders(headers) {
    return Object.entries(headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
  }
  // 请求 headers（对象 / headers 文本 / 已保存的 kv 数组）统一转成表格行；
  // headerRemarks 为 { 头名: 备注 }，按头名（不区分大小写）回填到对应行
  function headersToItems(headers, headerRemarks) {
    const blank = () => ({ key: '', value: '', remark: '', enabled: true, type: 'text', fileName: '', contentType: '', content: '' });
    const remarkMap = {};
    for (const [k, v] of Object.entries(headerRemarks && typeof headerRemarks === 'object' ? headerRemarks : {})) {
      remarkMap[String(k).toLowerCase()] = String(v ?? '');
    }
    if (Array.isArray(headers)) {
      return headers.map((h) => {
        const item = { ...blank(), ...(h && typeof h === 'object' ? h : { key: String(h ?? ''), value: '' }) };
        if (!item.remark && item.key) item.remark = remarkMap[String(item.key).toLowerCase()] || '';
        return item;
      });
    }
    let data = headers;
    if (typeof data === 'string') {
      const text = data.trim();
      let parsed = null;
      if (/^[\[{]/.test(text)) {
        try { parsed = JSON.parse(text); } catch (e) { /* 非法 JSON 时按文本行解析 */ }
      }
      if (parsed && typeof parsed === 'object') {
        data = parsed;
      } else {
        const out = [];
        for (const line of text.split(/\r?\n/)) {
          const t = line.trim();
          if (!t || t.startsWith('#')) continue;
          const i = t.indexOf(':');
          if (i > 0) out.push({ ...blank(), key: t.slice(0, i).trim(), value: t.slice(i + 1).trim() });
        }
        return out;
      }
    }
    if (Array.isArray(data)) return headersToItems(data, headerRemarks);
    return Object.entries(data || {}).map(([k, v]) => ({
      ...blank(), key: k, value: v == null ? '' : String(v),
      remark: remarkMap[String(k).toLowerCase()] || '',
    }));
  }

  // 按启用顺序合并所有已启用环境；请求下拉选中的当前环境排在最后，同名变量优先级最高
  function activeEnvs() {
    const envs = state.envIds.map((id) => state.environments.find((e) => e.id === id)).filter(Boolean);
    if (state.envId) {
      const i = envs.findIndex((e) => e.id === state.envId);
      if (i >= 0) envs.push(envs.splice(i, 1)[0]);
    }
    return envs;
  }
  function saveEnvIds() {
    localStorage.setItem('wApidebugEnvIds', JSON.stringify(state.envIds));
  }
  function saveEnvId() {
    if (state.envId) localStorage.setItem('wApidebugEnvId', state.envId);
    else localStorage.removeItem('wApidebugEnvId');
  }
  // 环境 tab 右键「启用」：可同时启用多个，不改动请求下拉的单选结果（除非取消了当前环境）
  function toggleEnv(id) {
    const i = state.envIds.indexOf(id);
    if (i >= 0) state.envIds.splice(i, 1);
    else state.envIds.push(id);
    if (state.envId && !state.envIds.includes(state.envId)) state.envId = '';
    if (!state.envId && state.envIds.length === 1) state.envId = state.envIds[0];
    saveEnvIds(); saveEnvId();
    renderEnvSelect();
    renderSidebar();
  }
  // 请求面板下拉：只能选一个，且选项只来自已启用的环境配置；只改变优先级，不改变启用集合
  function selectEnv(id) {
    state.envId = state.envIds.includes(id) ? id : '';
    saveEnvId();
    renderEnvSelect();
    renderSidebar();
  }
  function resolveVars(text) {
    const vars = {};
    for (const env of activeEnvs()) {
      for (const v of env.variables || []) if (v.enabled !== false && v.key) vars[v.key] = v.value;
    }
    return String(text ?? '').replace(/\{\{\s*([\w.-]+)\s*\}\}|<<\s*([\w.-]+)\s*>>/g, (m, a, b) => {
      const k = a || b;
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
  }

  function emptyBody(mode = 'none') {
    if (mode === 'json' || mode === 'text' || mode === 'raw') return { mode, content: '' };
    if (mode === 'urlencoded' || mode === 'form-data') return { mode, fields: [] };
    if (mode === 'file') return { mode, fileName: '', contentType: '', content: '' };
    return { mode: 'none' };
  }
  function kvItems(kind) {
    if (kind === 'params') return state.params;
    if (kind === 'headers') return state.headers;
    if (kind === 'body') return state.body.fields || (state.body.fields = []);
    if (kind === 'env') return state.editEnvVars;
    return [];
  }
  // ------------------------------ URL ↔ Params 同步 ------------------------------
  // 变量占位符 {{key}} / <<key>> 不参与百分号编码，否则 resolveVars 无法识别
  function encodeParamPart(v) {
    return String(v ?? '').split(/(\{\{[^}]*\}\}|<<[^>]*>>)/g)
      .map((p) => /^(\{\{[^}]*\}\}|<<[^>]*>>)$/.test(p) ? p : encodeURIComponent(p)).join('');
  }
  function splitUrl(url) {
    const i = url.indexOf('#');
    const hash = i >= 0 ? url.slice(i) : '';
    const main = i >= 0 ? url.slice(0, i) : url;
    const q = main.indexOf('?');
    return { base: q >= 0 ? main.slice(0, q) : main, query: q >= 0 ? main.slice(q + 1) : '', hash };
  }
  function parseUrlQuery(query) {
    const out = [];
    for (const [k, v] of new URLSearchParams(query)) {
      out.push({ key: k, value: v, remark: '', enabled: true, type: 'text', fileName: '', contentType: '', content: '' });
  }
  return out;
}
  function buildUrlQuery(params) {
    const parts = [];
    for (const p of params || []) {
      if (p.enabled === false || !p.key) continue;
      parts.push(`${encodeParamPart(p.key)}=${encodeParamPart(p.value || '')}`);
    }
    return parts.length ? `?${parts.join('&')}` : '';
  }
  // Params 表格为唯一数据源：编辑表格时回写 URL 输入框（不派发事件，避免循环）
  function syncParamsToUrl() {
    const el = $('url');
    if (!el) return;
    const { base, hash } = splitUrl(el.value);
    const next = base + buildUrlQuery(state.params) + hash;
    el.value = next;
    state.lastUrlQuery = splitUrl(next).query;
  }
  // 用户手动改 URL 的查询串时才解析进 Params，表格自身编辑不会反向覆盖
  function syncUrlToParams() {
    const query = splitUrl($('url').value).query;
    if (query === state.lastUrlQuery) return false;
    state.lastUrlQuery = query;
    // 手改 URL 重建 Params 时按 key 保留原有备注
    const prevRemarks = {};
    for (const p of state.params) if (p.key) prevRemarks[p.key] = p.remark || '';
    state.params = parseUrlQuery(query).map((p) => ({ ...p, remark: prevRemarks[p.key] || '' }));
    renderKvPanels();
    return true;
  }

  // ------------------------------ KV 导入（JSON / key:value） ------------------------------
  function kvImportValue(v) {
    if (v == null) return '';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }
  function kvImportPair(key, value) {
    const k = String(key ?? '').trim().replace(/^["']|["']$/g, '');
    if (!k) return null;
    return { key: k, value: kvImportValue(value), remark: '', enabled: true, type: 'text', fileName: '', contentType: '', content: '' };
  }
  function parseKvImport(text) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    // 1) 合法 JSON 对象，或 [{key,value}] 数组
    if (/^[\[{]/.test(raw)) {
      let data = null;
      try { data = JSON.parse(raw); } catch (e) { /* 落到 key:value 行解析 */ }
      if (data && typeof data === 'object') {
        const pairs = Array.isArray(data)
          ? data.map((x) => (x && typeof x === 'object') ? [x.key ?? x.name ?? '', x.value ?? ''] : ['', ''])
          : Object.entries(data);
        return pairs.map(([k, v]) => kvImportPair(k, v)).filter(Boolean);
      }
    }
    // 2) 查询串 a=1&b=2（单行）
    if (!/[\r\n]/.test(raw) && raw.includes('&') && !raw.includes(':')) {
      return parseUrlQuery(raw);
    }
    // 3) 多行 key: value / key=value / "key": "value", / # 注释
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim().replace(/[,;]\s*$/, '');
      if (!t || t.startsWith('#') || /^[\[\]{}]$/.test(t)) continue;
      let i = t.search(/[:=\t]/);
      if (i < 0) continue;
      let key = t.slice(0, i).trim().replace(/^["']|["']$/g, '');
      let value = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
      // value 里若残留 " 或 , 结尾（JSON 风格），再清一次
      value = value.replace(/["',;]\s*$/, '');
      const pair = kvImportPair(key, value);
      if (pair) out.push(pair);
    }
    return out;
  }
  function applyKvImport(kind) {
    const input = root.querySelector('.kv-import-input');
    const items = parseKvImport(input ? input.value : '');
    if (!items.length) return toast('未解析到键值对', true);
    const kv = root.querySelector(`.kv[data-kv="${kind}"]`);
    if (kv) syncKv(kv, kind);
    const list = kvItems(kind);
    for (const it of items) {
      const hit = list.find((p) => p.key === it.key);
      if (hit) { hit.value = it.value; hit.enabled = true; }
      else list.push(it);
    }
    state.kvImport = '';
    state.kvImportText = '';
    if (kind === 'params') { renderKvPanels(); syncParamsToUrl(); }
    else if (kind === 'headers') renderKvPanels();
    else if (kind === 'body') renderBodyEditor();
    else if (kind === 'env') renderEnvPane();
    else renderSidebar();
    toast(`已导入 ${items.length} 项`);
  }

  function kvHtml(items, opts = {}) {
    const withFile = !!opts.withFile;
    const withRemark = !!opts.withRemark;
    const importKind = opts.importKind || '';
    // 列宽：勾选/删除列固定 28px；Value 列自适应剩余宽度（最宽）；Key 次之；备注列最窄
    const colgroup = `<colgroup><col class="kv-col-c"><col class="kv-col-key${withFile ? ' kv-col-key-narrow' : ''}">`
      + `${withFile ? '<col class="kv-col-type">' : ''}<col class="kv-col-value">`
      + `${withRemark ? '<col class="kv-col-remark">' : ''}<col class="kv-col-c"></colgroup>`;
    let html = `<table class="kv-table">${colgroup}<thead><tr><th class="kv-c"></th><th>Key</th>${withFile ? '<th>类型</th>' : ''}<th>Value</th>${withRemark ? '<th>备注</th>' : ''}<th class="kv-c"></th></tr></thead><tbody>`;
    items.forEach((it, i) => {
      const file = withFile && it.type === 'file';
      const valueCell = file
        ? `<input type="file" class="kv-file" data-index="${i}"><span class="kv-filename">${esc(it.fileName || '未选择文件')}</span>`
        : `<input class="kv-value" data-index="${i}" value="${esc(it.value || '')}" placeholder="value">`;
      const typeCell = withFile
        ? `<td><select class="kv-type" data-index="${i}"><option value="text"${file ? '' : ' selected'}>文本</option><option value="file"${file ? ' selected' : ''}>文件</option></select></td>`
        : '';
      const remarkCell = withRemark
        ? `<td><input class="kv-remark" data-index="${i}" value="${esc(it.remark || '')}" placeholder="备注"></td>`
        : '';
      html += `<tr data-index="${i}">
        <td class="kv-c"><input type="checkbox" class="kv-enabled" data-index="${i}"${it.enabled !== false ? ' checked' : ''}></td>
        <td><input class="kv-key" data-index="${i}" value="${esc(it.key || '')}" placeholder="key"></td>
        ${typeCell}<td>${valueCell}</td>${remarkCell}
        <td class="kv-c"><button class="del kv-del" data-action="kv-del" data-index="${i}" title="删除行">×</button></td></tr>`;
    });
    let tools = `<div class="kv-tools"><button class="btn btn-mini" data-action="kv-add">+ 添加一行</button>`;
    if (importKind) {
      tools += `<button class="btn btn-mini" data-action="kv-import-toggle" data-kind="${importKind}">${state.kvImport === importKind ? '收起导入' : '导入 JSON / key:value / key=value'}</button>`;
    }
    tools += '</div>';
    let importBox = '';
    if (importKind && state.kvImport === importKind) {
      importBox = `<div class="kv-import-box">
        <textarea class="kv-import-input" placeholder="粘贴 JSON 对象，或每行 key: value / key=value&#10;例：{&quot;a&quot;: 1, &quot;b&quot;: &quot;two&quot;}&#10;例：a: 1&#10;b=two">${esc(state.kvImportText)}</textarea>
        <div class="inline-box"><button class="btn btn-mini btn-primary" data-action="kv-import-do" data-kind="${importKind}">导入</button>
          <button class="btn btn-mini" data-action="kv-import-toggle" data-kind="${importKind}">取消</button></div></div>`;
    }
    return `${html}</tbody></table>${tools}${importBox}`;
  }
  function syncKv(container, kind) {
    const items = kvItems(kind);
    container.querySelectorAll('tbody tr').forEach((tr) => {
      const i = Number(tr.dataset.index);
      if (!items[i]) return;
      const key = tr.querySelector('.kv-key');
      const val = tr.querySelector('.kv-value');
      const rem = tr.querySelector('.kv-remark');
      const en = tr.querySelector('.kv-enabled');
      if (key) items[i].key = key.value;
      if (val) items[i].value = val.value;
      if (rem) items[i].remark = rem.value;
      if (en) items[i].enabled = en.checked;
    });
  }
  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  // 展开集合时按集合目录读取请求文件；每个集合一个目录，目录内 1 个请求 1 个文件
  async function loadCollectionRequests(collectionId) {
    const list = await api.requests(collectionId);
    state.colReqs[collectionId] = list;
    return list;
  }
  // 从已加载的集合目录中查找单个请求（返回请求与其所在集合 id）
  function findRequestEntry(id) {
    for (const [collectionId, list] of Object.entries(state.colReqs)) {
      const hit = (list || []).find((r) => r.id === id);
      if (hit) return { req: hit, collectionId };
    }
    return null;
  }
  function findRequest(id) {
    const found = findRequestEntry(id);
    return found ? found.req : null;
  }
  // 汇总当前已加载（展开中）集合目录下的请求
  function loadedRequests() {
    return Object.values(state.colReqs).reduce((out, list) => out.concat(list || []), []);
  }
  // 同步 state.requests 视图（保留给依赖它的旧逻辑）
  function syncRequestsView() {
    state.requests = loadedRequests();
  }

  async function loadAll() {
    try {
      const [collections, environments, history] = await Promise.all([
        api.collections(), api.environments(), api.history(),
      ]);
      state.collections = collections;
      state.environments = environments;
      state.history = history;
      // 清理已删除集合对应的请求缓存
      const alive = new Set(collections.map((c) => c.id));
      for (const id of Object.keys(state.colReqs)) {
        if (!alive.has(id)) delete state.colReqs[id];
      }
      // 仅对当前处于展开状态的集合查询其目录下的请求文件
      const expanded = collections.filter((c) => !state.collapsed[c.id]);
      await Promise.all(expanded.map((c) => loadCollectionRequests(c.id)));
      syncRequestsView();
      // 清理已被删除的环境（例如导入数据覆盖了环境列表）
      const valid = state.envIds.filter((id) => state.environments.some((e) => e.id === id));
      if (valid.length !== state.envIds.length) { state.envIds = valid; saveEnvIds(); }
      if (state.envId && !state.envIds.includes(state.envId)) { state.envId = ''; saveEnvId(); }
      renderEnvSelect();
      renderSidebar();
      renderSaveBox();
      if (state.activeEnvId) renderEnvPane();
    } catch (err) {
      toast(err.message, true);
    }
  }

  function renderEnvSelect() {
    const sel = $('env-select');
    // 下拉里只展示已启用的环境配置；单选，选中的即当前环境（变量优先级最高）
    const shown = state.envIds.map((id) => state.environments.find((e) => e.id === id)).filter(Boolean);
    sel.innerHTML = '<option value="">环境：无</option>' +
      shown.map((e) => `<option value="${esc(e.id)}"${e.id === state.envId ? ' selected' : ''}>环境：${esc(e.name)}</option>`).join('');
    sel.title = `当前请求选用的环境（只能选一个，共 ${shown.length} 个已启用配置）`;
  }

  function renderSidebar() {
    const body = $('side-body');
    root.querySelectorAll('#side-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === state.sideTab));
    if (state.sideTab === 'collections') body.innerHTML = renderCollections();
    else if (state.sideTab === 'environments') body.innerHTML = renderEnvironments();
    else body.innerHTML = renderHistory();
  }

  // ------------------------------ 右侧环境变量详情面板 ------------------------------
  // 与集合「点请求 → 右侧展示请求」一致：点环境 → 右侧展示该环境的变量（可编辑）
  function renderEnvPane() {
    const env = state.environments.find((x) => x.id === state.activeEnvId);
    if (!env) return hideEnvPane();
    $('env-pane-name').textContent = env.name;
    $('env-pane-save').dataset.id = env.id;
    $('env-pane-body').innerHTML = `<div class="kv" data-kv="env">${kvHtml(state.editEnvVars, { importKind: 'env' })}</div>`;
  }
  function showEnvPane(id) {
    const env = state.environments.find((x) => x.id === id);
    if (!env) return;
    state.activeEnvId = id;
    state.editEnvVars = JSON.parse(JSON.stringify(env.variables || []));
    root.querySelector('.request-pane').classList.add('hidden');
    root.querySelector('.response-pane').classList.add('hidden');
    $('env-pane').classList.remove('hidden');
    renderEnvPane();
    renderSidebar();
  }
  function hideEnvPane() {
    state.activeEnvId = '';
    $('env-pane').classList.add('hidden');
    root.querySelector('.request-pane').classList.remove('hidden');
    root.querySelector('.response-pane').classList.remove('hidden');
  }

  // 多级集合：以 parentId 组成树，根集合 parentId 为 null
  function childrenOf(parentId) {
    return state.collections.filter((c) => (c.parentId || null) === (parentId || null));
  }
  function descendantIds(id) {
    const out = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const c of state.collections) {
        if (c.parentId && out.has(c.parentId) && !out.has(c.id)) {
          out.add(c.id);
          changed = true;
        }
      }
    }
    return out;
  }
  function collectionPath(id) {
    const parts = [];
    const seen = new Set();
    let cur = state.collections.find((c) => c.id === id);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      parts.unshift(cur.name);
      cur = cur.parentId ? state.collections.find((c) => c.id === cur.parentId) : null;
    }
    return parts.join(' / ');
  }

  function renderCollections() {
    // 与 rules 列表一致：列表内不放新建按钮，全部走右键菜单；
    // 菜单触发的输入框（showNewCollection / curlPanel）仍在这里按需渲染。
    let html = '';
    if (state.showNewCollection) {
      const parent = state.newCollectionParentId
        ? state.collections.find((c) => c.id === state.newCollectionParentId) : null;
      html += `<div class="inline-box"><input id="col-new-name" placeholder="${parent ? `「${esc(parent.name)}」下的子集合名称` : '集合名称'}">
        <button class="btn btn-mini btn-primary" data-action="col-new-confirm" data-id="${esc(parent ? parent.id : '')}">确定</button>
        <button class="btn btn-mini" data-action="col-new-cancel">取消</button></div>`;
    }
    if (!state.collections.length) return html + '<div class="empty">暂无集合，右键新建</div>';
    return html + renderCollectionLevel('', 0);
  }

  function renderCollectionLevel(parentId, depth) {
    let html = '';
    const pad = `padding-left:${5 + depth * 12}px`;
    for (const c of childrenOf(parentId)) {
      // 折叠时不读取目录；展开后 state.colReqs[c.id] 即该集合目录下的请求文件内容
      const loaded = state.colReqs[c.id];
      const list = loaded || [];
      const count = typeof c.requestCount === 'number' ? c.requestCount : list.length;
      const collapsed = !!state.collapsed[c.id];
      const editing = state.editColId === c.id;
      html += `<div class="group-title" data-ctx="collection" data-id="${esc(c.id)}" style="${pad}">
        <button class="col-toggle" data-action="toggle-collection" data-id="${esc(c.id)}" title="${collapsed ? '展开' : '折叠'}集合">${collapsed ? '▸' : '▾'}</button>
        ${editing
          ? `<input class="col-name" id="col-rename-input" value="${esc(c.name)}" title="修改集合名称">
             <button class="btn btn-mini btn-primary" data-action="col-rename-confirm" data-id="${esc(c.id)}">确定</button>
             <button class="btn btn-mini" data-action="col-rename-cancel">取消</button>`
          : `<span class="col-name-text" title="${esc(c.name)}（右键操作）">${esc(c.name)}</span>
             <span class="meta">(${count})</span>`}
      </div>`;
      if (collapsed) continue;
      html += '<div class="col-children">';
      if (!loaded) html += `<div class="empty" style="padding:6px 6px 6px ${5 + depth * 12}px">加载中…</div>`;
      else if (!list.length && !childrenOf(c.id).length) html += `<div class="empty" style="padding:6px 6px 6px ${5 + depth * 12}px">空集合</div>`;
      for (const r of list) {
        const active = state.current.id === r.id ? ' active' : '';
        const renaming = state.editReqId === r.id;
        html += `<div class="item${active}" data-ctx="request" data-id="${esc(r.id)}" style="${pad}"${renaming ? '' : ' data-action="load-request"'}>
          <span class="method method-${esc(String(r.method || 'GET')).toLowerCase()}">${esc(r.method)}</span>
          ${renaming
            ? `<input class="item-name" id="req-rename-input" value="${esc(r.name)}" title="修改请求名称">
               <button class="btn btn-mini btn-primary" data-action="req-rename-confirm" data-id="${esc(r.id)}">确定</button>
               <button class="btn btn-mini" data-action="req-rename-cancel">取消</button>`
            : `<span class="grow" title="右键操作该请求">${esc(r.name)}</span>`}
        </div>`;
      }
      if (state.curlPanel === c.id) {
        html += `<div class="curl-box">
          <textarea id="curl-input" class="curl-input" placeholder="粘贴 cURL 命令，例如：&#10;curl -X POST 'https://api.example.com/users' -H 'Content-Type: application/json' -d '{&quot;name&quot;:&quot;tom&quot;}'"></textarea>
          <div class="inline-box"><button class="btn btn-mini btn-primary" data-action="curl-import" data-id="${esc(c.id)}">导入</button>
            <button class="btn btn-mini" data-action="curl-close">取消</button></div></div>`;
      }
      html += renderCollectionLevel(c.id, depth + 1);
      html += '</div>';
    }
    return html;
  }

  function renderEnvironments() {
    // 与集合页一致：列表内不放新建按钮，全部走右键菜单；菜单触发的输入框仍在这里渲染
    let html = '';
    if (state.showNewEnv) {
      html += `<div class="inline-box"><input id="env-new-name" placeholder="环境名称">
        <button class="btn btn-mini btn-primary" data-action="env-new-confirm">确定</button>
        <button class="btn btn-mini" data-action="env-new-cancel">取消</button></div>`;
    }
    if (!state.environments.length) return html + '<div class="empty">暂无环境，右键新建</div>';
    for (const e of state.environments) {
      const renaming = state.editEnvNameId === e.id;
      const active = state.envIds.includes(e.id);
      html += `<div class="env-item${active ? ' env-active' : ''}${state.activeEnvId === e.id ? ' env-selected' : ''}" data-ctx="env" data-id="${esc(e.id)}">
        <div class="env-row">
          ${renaming
            ? `<input class="env-rename-input" id="env-rename-input" value="${esc(e.name)}" title="修改环境名称">
               <button class="btn btn-mini btn-primary" data-action="env-rename-confirm" data-id="${esc(e.id)}">确定</button>
               <button class="btn btn-mini" data-action="env-rename-cancel">取消</button>`
            : `<span class="env-name-text" title="${esc(e.name)}（右键操作）">${active ? '● ' : '○ '}${esc(e.name)}</span>
               <span class="meta">${((e.variables || []).length)} 个变量</span>`}
        </div>`;
      html += '</div>';
    }
    return html + '<div class="env-tip">点击环境项在右侧展示变量<br>右键可启用（支持多个）/ 重命名 / 编辑变量 / 删除<br>已启用的配置会出现在请求下拉里，请求只能选一个（所选优先）</div>';
  }

  function renderHistory() {
    let html = '<button class="btn btn-block" data-action="clear-history">清空历史</button>';
    if (!state.history.length) return html + '<div class="empty">暂无发送记录</div>';
    for (const h of state.history) {
      const color = h.response.status >= 400 || h.error ? 'var(--c-error)' : 'var(--c-ok)';
      html += `<div class="history-item" data-action="load-history" data-id="${esc(h.id)}" title="点击载入编辑器">
        <div class="line"><span class="method" style="color:${color}">${esc(h.response.status || 'ERR')}</span>
          <span class="grow">${esc(h.request.method)}</span><span>${esc(formatDuration(h.response.duration))}</span></div>
        <div class="url">${esc(h.request.url)}</div></div>`;
    }
    return html;
  }

  function renderKvPanels() {
    $('params-kv').innerHTML = kvHtml(state.params, { importKind: 'params', withRemark: true });
    $('headers-kv').innerHTML = kvHtml(state.headers, { importKind: 'headers', withRemark: true });
  }
  function renderBodyEditor() {
    const box = $('body-editor');
    const mode = state.body.mode || 'none';
    $('body-mode').value = mode;
    $('body-hint').textContent = BODY_HINTS[mode] || '';
    if (mode === 'none') { box.innerHTML = '<div class="empty">该请求不发送请求体</div>'; return; }
    if (['json', 'text', 'raw'].includes(mode)) {
      box.innerHTML = `<textarea id="body-content" class="editor" placeholder="请求体内容，支持 {{变量}}">${esc(state.body.content || '')}</textarea>`;
      return;
    }
    if (mode === 'urlencoded' || mode === 'form-data') {
      box.innerHTML = `<div class="kv" data-kv="body">${kvHtml(state.body.fields || [], { withFile: mode === 'form-data', importKind: 'body', withRemark: true })}</div>`;
      return;
    }
    if (mode === 'file') {
      box.innerHTML = `<div class="file-box"><input type="file" id="body-file"><span class="meta">${esc(state.body.fileName || '未选择文件')}</span></div>`;
    }
  }
  function renderEditor() {
    state.exampleId = '';
    state.examplePanel = false;
    $('method').value = state.current.method || 'GET';
    $('url').value = state.current.url || '';
    $('current-name').textContent = state.current.name ? `已载入：${state.current.name}` : '';
    state.params = Array.isArray(state.current.params) ? JSON.parse(JSON.stringify(state.current.params)) : [];
    state.headers = headersToItems(state.current.headers, state.current.headerRemarks);
    const b = state.current.body;
    state.body = (b && typeof b === 'object') ? JSON.parse(JSON.stringify(b)) : emptyBody('raw');
    if (!state.body.mode) state.body = emptyBody('raw');
    state.lastUrlQuery = '';
    renderKvPanels();
    renderBodyEditor();
    syncParamsToUrl(); // 载入请求后把已保存的 Params 回显到 URL 输入框
    renderExamples();
    root.querySelectorAll('#req-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.reqTab === state.reqTab));
    root.querySelectorAll('.req-panel').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== state.reqTab));
  }

  // 响应大小智能换算：B / KB / MB / GB / TB（1024 进制，小数按量级取 1~2 位）
  function formatSize(n) {
    const size = Number(n);
    if (!Number.isFinite(size) || size <= 0) return '0 B';
    if (size < 1024) return `${Math.round(size)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = size / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return `${parseFloat(v.toFixed(v < 10 ? 2 : 1))} ${units[i]}`;
  }

  // 响应耗时智能换算：ms / s / m / h，小数按量级取 1~2 位
  function formatDuration(n) {
    const ms = Number(n);
    if (!Number.isFinite(ms) || ms <= 0) return '0 ms';
    if (ms < 1000) return `${Math.round(ms)} ms`;
    const total = ms / 1000;
    if (total < 60) return `${parseFloat(total.toFixed(total < 10 ? 2 : 1))} s`;
    if (total < 3600) {
      const m = Math.floor(total / 60);
      return `${m} m ${parseFloat((total - m * 60).toFixed(1))} s`;
    }
    const h = Math.floor(total / 3600);
    return `${h} h ${Math.floor((total - h * 3600) / 60)} m`;
  }

  // 响应 Body：JSON 类型（Content-Type 含 json，或内容本身是对象/数组）缩进格式化后展示
  function formatResponseBody(resp) {
    const text = resp && resp.body != null ? String(resp.body) : '';
    if (!text) return '';
    const headers = (resp && resp.headers) || {};
    const ctKey = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type');
    const isJson = ctKey && /json/i.test(String(headers[ctKey]));
    const trimmed = text.trim();
    if (isJson || /^[\[{]/.test(trimmed)) {
      try { return JSON.stringify(JSON.parse(trimmed), null, 2); } catch (e) { /* 非法 JSON 原样输出 */ }
    }
    return text;
  }

  // 当前选中响应 tab 的纯文本（显示与复制共用同一来源，避免复制错 tab 的内容）
  function responseText() {
    const r = state.response;
    if (!r) return '';
    if (state.resTab === 'headers') return stringifyHeaders(r.response.headers) || '';
    return formatResponseBody(r.response);
  }

  function renderResponse() {
    const r = state.response;
    $('meta').textContent = r
      ? `状态 ${r.response.status} ${r.response.statusText || ''} · ${formatDuration(r.response.duration)} · ${formatSize(r.response.size)}${r.proxy ? ` · 代理 ${r.proxy}` : ''}`
      : '';
    root.querySelectorAll('#res-tabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.resTab === state.resTab));
    if (!r) { $('response-body').textContent = '尚未发送请求'; return; }
    $('response-body').textContent = responseText() || (state.resTab === 'headers' ? '(无响应头)' : '(空响应体)');
  }

  // ------------------------------ 返回数据（响应示例） ------------------------------
  function currentResponses() {
    return (state.current && Array.isArray(state.current.responses)) ? state.current.responses : [];
  }
  function exampleFromResponse(r) {
    const rr = (r && r.response) || {};
    return {
      id: `ex-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: rr.status >= 200 && rr.status < 400 ? '成功' : '失败',
      status: Number(rr.status) || 0, statusText: rr.statusText || '',
      headers: rr.headers || {}, body: rr.body || '',
      size: Number(rr.size) || 0, duration: Number(rr.duration) || 0,
    };
  }
  function defaultExampleName() {
    const rr = (state.response && state.response.response) || {};
    const base = rr.status >= 200 && rr.status < 400 ? '成功' : '失败';
    const names = currentResponses().map((x) => x.name);
    if (!names.includes(base)) return base;
    let i = 2;
    while (names.includes(`${base} ${i}`)) i++;
    return `${base} ${i}`;
  }
  function renderExamples() {
    const box = $('res-examples');
    const list = currentResponses();
    const canSave = !!(state.response && state.current.id);
    if (!list.length && !canSave) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.classList.remove('hidden');
    let html = '<span class="ex-label">返回数据</span>';
    for (const ex of list) {
      const active = state.exampleId === ex.id ? ' active' : '';
      html += `<span class="ex-chip${active}" data-action="load-example" data-id="${esc(ex.id)}" title="点击回放该返回数据">${esc(ex.name)}<button class="ex-del" data-action="del-example" data-id="${esc(ex.id)}" title="删除">×</button></span>`;
    }
    if (state.examplePanel) {
      html += `<input id="example-name" class="ex-name" value="${esc(defaultExampleName())}" placeholder="名称，如 成功 / 失败">
        <button class="btn btn-mini btn-primary" data-action="example-save">保存</button>
        <button class="btn btn-mini" data-action="example-cancel">取消</button>`;
    } else if (canSave) {
      html += '<button class="btn btn-mini" data-action="add-example">+ 保存当前响应</button>';
    }
    box.innerHTML = html;
  }
  function playExample(ex) {
    state.exampleId = ex.id;
    state.resTab = 'body';
    state.response = {
      response: {
        status: ex.status, statusText: ex.statusText, headers: ex.headers || {},
        body: ex.body || '', size: ex.size || 0, duration: ex.duration || 0,
      }, proxy: null, error: null,
    };
    renderResponse();
    renderExamples();
  }
  async function saveExamples(list) {
    const saved = await api.updateRequest(state.current.id, { responses: list });
    state.current.responses = saved.responses || list;
    await loadAll();
    renderExamples();
  }

  // applyVars=true 用于发送（把 {{key}} 替换为当前环境变量值）；
  // applyVars=false 用于确认保存，请求定义原样落盘，占位符留到发送时再解析。
  function collectForm(applyVars = true) {
    const sub = applyVars ? resolveVars : (v) => String(v ?? '');
    const headers = {};
    const headerRemarks = {};
    for (const h of state.headers) {
      if (h.enabled === false || !h.key) continue;
      const k = sub(h.key);
      headers[k] = sub(h.value || '');
      // 备注仅作展示说明，不做变量替换，按头名单独落盘
      const remark = String(h.remark || '').trim();
      if (remark) headerRemarks[k] = remark;
    }
    const body = JSON.parse(JSON.stringify(state.body));
    if (body.mode !== 'file' && typeof body.content === 'string') body.content = sub(body.content);
    if (Array.isArray(body.fields)) {
      body.fields = body.fields.map((f) => ({ ...f, key: sub(f.key), value: sub(f.value || '') }));
    }
    return {
      method: $('method').value,
      // Params 表格是唯一数据源：URL 输入框里的查询串只用于展示/解析，
      // 发送给后端时剥离，由后端 applyParams 按 params 重新拼接，避免参数重复
      url: splitUrl(sub($('url').value.trim())).base,
      headers,
      headerRemarks,
      params: state.params.map((p) => ({ ...p, key: sub(p.key), value: sub(p.value || '') })),
      body,
    };
  }

  async function doSend() {
    const payload = collectForm();
    if (!payload.url) return toast('请填写 URL', true);
    const btn = $('send');
    btn.disabled = true; btn.textContent = '发送中…';
    try {
      state.response = await api.send(payload);
      state.resTab = 'body';
      state.exampleId = '';
      renderResponse();
      renderExamples();
      state.history = await api.history();
      if (state.sideTab === 'history') renderSidebar();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false; btn.textContent = '发送';
    }
  }

  async function doSave() {
    if (!state.collections.length) return toast('请先新建集合', true);
    const name = $('save-name').value.trim();
    if (!name) return toast('请填写请求名称', true);
    // 请求对象不含 collectionId：目标集合由查询参数指定
    const collectionId = $('save-collection').value;
    // 保存不做环境变量解析替换：URL / Params / Headers / Body 里的 {{key}} 原样保存
    const payload = { ...collectForm(false), name };
    if (!payload.url) return toast('请填写 URL 后再保存', true);
    // 确认保存时若已有返回数据，一并存为该请求的响应示例（内容相同的不重复添加）
    if (state.response) {
      const ex = exampleFromResponse(state.response);
      const list = currentResponses().map((x) => ({ ...x }));
      if (!list.some((x) => x.status === ex.status && x.body === ex.body)) list.push(ex);
      payload.responses = list;
    }
    try {
      const saved = state.current.id
        ? await api.updateRequest(state.current.id, payload, collectionId)
        : await api.addRequest(payload, collectionId);
      state.current = { ...saved };
      state.curColId = collectionId;
      state.examplePanel = false;
      toast('已保存');
      await loadAll();
      renderEditor();
    } catch (err) { toast(err.message, true); }
  }

  // 当前请求所在集合 id（请求对象不带 collectionId，用单独字段记录）
  function currentCollectionId() {
    return state.curColId || '';
  }

  // 保存行常驻在请求区最上方：只负责同步集合下拉与请求名称。
  // reset=true 时按当前载入的请求重置（载入请求 / 新建请求），否则保留用户已输入的内容。
  function renderSaveBox(reset) {
    const sel = $('save-collection');
    const fallback = state.collections.length ? state.collections[0].id : '';
    const curCol = currentCollectionId();
    const wanted = reset ? (curCol || fallback)
      : (sel.value || curCol || fallback);
    sel.innerHTML = state.collections.map((c) =>
      `<option value="${esc(c.id)}"${c.id === wanted ? ' selected' : ''}>${esc(collectionPath(c.id))}</option>`).join('');
    if (reset || !$('save-name').value) $('save-name').value = state.current.name || '';
  }

  function loadFromRecord(req) {
    const mode = req.bodyMode;
    let body = emptyBody('none');
    if (['json', 'text', 'raw', 'urlencoded'].includes(mode) && typeof req.body === 'string') {
      body = emptyBody(mode);
      if (mode !== 'urlencoded') body.content = req.body;
    }
    state.current = {
      id: req.id, name: req.name,
      method: req.method || 'GET', url: req.url || '',
      headers: stringifyHeaders(req.headers), headerRemarks: req.headerRemarks || {},
      params: req.params || [], body,
    };
    state.curColId = '';
    renderEditor();
    renderSaveBox(true);
  }

  // ------------------------------ cURL 导入 ------------------------------
  // 按 shell 词法拆分：单/双引号、反斜杠转义、反斜杠续行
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
      return { key: i < 0 ? dec(part) : dec(part.slice(0, i)), value: i < 0 ? '' : dec(part.slice(i + 1)), enabled: true, type: 'text' };
    });
  }

  function kvField(text) {
    const i = String(text).indexOf('=');
    return { key: i < 0 ? text : text.slice(0, i), value: i < 0 ? '' : text.slice(i + 1), enabled: true, type: 'text' };
  }

  function parseCurl(text) {
    const queue = curlTokens(String(text || '').trim());
    if (!queue.length) throw new Error('请粘贴 cURL 命令');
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
    if (!raw.url) throw new Error('cURL 命令里没找到 URL');

    const headerObj = {};
    for (const h of raw.headers) {
      const i = h.indexOf(':');
      if (i > 0) headerObj[h.slice(0, i).trim()] = h.slice(i + 1).trim();
    }
    const hasHeader = (name) => Object.keys(headerObj).some((k) => k.toLowerCase() === name);
    const ctKey = Object.keys(headerObj).find((k) => k.toLowerCase() === 'content-type');
    const ct = ctKey ? headerObj[ctKey] : '';
    if (raw.user && !hasHeader('authorization')) {
      let basic;
      try { basic = btoa(unescape(encodeURIComponent(raw.user))); } catch (e) { basic = btoa(raw.user); }
      raw.headers.push('Authorization: Basic ' + basic);
    }

    let body = emptyBody('none');
    if (raw.form.length) {
      body = emptyBody('form-data'); body.fields = raw.form.map(kvField);
    } else if (raw.urlencoded.length) {
      body = emptyBody('urlencoded'); body.fields = raw.urlencoded.map(kvField);
    } else if (raw.data.length) {
      const content = raw.data.join('&');
      if (/json/i.test(ct)) { body = emptyBody('json'); body.content = content; }
      // curl -d 默认按 application/x-www-form-urlencoded 发送；无 Content-Type 且形如 k=v&... 时同样处理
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
    } catch (e) { /* 非法 URL 原样保留，发送时由后端报错 */ }
    return {
      method: (raw.method || (body.mode !== 'none' ? 'POST' : 'GET')).toUpperCase(),
      url, params, body, name, headers: raw.headers.join('\n'),
    };
  }

  // 新建请求 / 导入 cURL 前，清空请求与响应两侧的所有临时状态，
  // 避免残留上次的响应内容、选中的 tab、导入框、回放示例等
  // 清空响应侧的全部状态（响应面板、tab、回放高亮、命名面板）。
  // 新建/导入 cURL、删除返回数据后都调用，避免已删除/已切换的响应内容残留。
  function clearResponse() {
    state.response = null;
    state.resTab = 'body';
    state.exampleId = '';
    state.examplePanel = false;
    renderResponse();
    renderExamples();
  }
  function clearForNewRequest() {
    clearResponse();
    state.reqTab = 'params';
    state.kvImport = '';
    state.kvImportText = '';
    state.lastUrlQuery = '';
  }

  function applyCurlImport(text, collectionId) {
    const parsed = parseCurl(text);
    state.current = {
      method: parsed.method, url: parsed.url, name: parsed.name,
      headers: parsed.headers, params: parsed.params, body: parsed.body,
    };
    state.curColId = collectionId || '';
    renderEditor();
    renderSaveBox(true);
  }

  // 集合重命名：只有点「确定」或输入框回车才提交，取消/失焦不会误保存
  // 集合 id 由名称拼音首字母生成，重命名后 id 与目录可能变化，前端缓存与选中态需同步迁移
  async function commitColRename(id) {
    const input = $('col-rename-input');
    const name = input ? input.value.trim() : '';
    if (!name) return toast('请填写集合名称', true);
    const next = await api.updateCollection(id, { name });
    const newId = next && next.id ? next.id : id;
    if (newId !== id) {
      if (state.colReqs[id]) { state.colReqs[newId] = state.colReqs[id]; delete state.colReqs[id]; }
      if (Object.prototype.hasOwnProperty.call(state.collapsed, id)) {
        state.collapsed[newId] = state.collapsed[id];
        delete state.collapsed[id];
        localStorage.setItem('wApidebugCollapsed', JSON.stringify(state.collapsed));
      }
      if (state.curColId === id) state.curColId = newId;
      if (state.curlPanel === id) state.curlPanel = newId;
    }
    state.editColId = '';
    await loadAll();
    renderSaveBox(true);
    toast('集合已重命名');
  }

  // 环境 / 请求重命名：与集合一致，只有点「确定」或输入框回车才提交
  async function commitEnvRename(id) {
    const input = $('env-rename-input');
    const name = input ? input.value.trim() : '';
    if (!name) return toast('请填写环境名称', true);
    await api.updateEnvironment(id, { name });
    state.editEnvNameId = '';
    await loadAll();
    toast('环境已重命名');
  }
  async function commitReqRename(id) {
    const input = $('req-rename-input');
    const name = input ? input.value.trim() : '';
    if (!name) return toast('请填写请求名称', true);
    await api.updateRequest(id, { name });
    if (state.current.id === id) state.current.name = name;
    state.editReqId = '';
    await loadAll();
    toast('请求已重命名');
  }

  async function copyText(text, label) {
    if (!text) return toast('没有可复制的内容', true);
    try {
      await navigator.clipboard.writeText(text);
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      document.body.removeChild(ta);
      if (!ok) return toast('复制失败，请手动复制', true);
    }
    toast(`已复制${label}`);
  }
  function downloadJson(filename, data) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 0);
  }
  function pickImportFile() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (file) {
        try {
          const result = await api.importData(JSON.parse(await file.text()));
          await loadAll();
          toast('导入完成：' + JSON.stringify(result.imported || {}));
        } catch (err) { toast('导入失败：' + err.message, true); }
      }
      document.body.removeChild(input);
    });
    input.click();
  }

  // ------------------------------ 右键菜单（与 rules / values 列表同款） ------------------------------
  // 复用 whistle WebUI 已加载的 .w-ctx-menu / .w-ctx-list / .w-ctx-item 主题样式，
  // 菜单挂在 body 上按绝对坐标定位，定位算法与 util.getMenuPosition 一致。
  let ctxMenuEl = null;
  let ctxConfirmAction = '';

  function getCtxMenuEl() {
    if (ctxMenuEl) return ctxMenuEl;
    ctxMenuEl = document.createElement('div');
    ctxMenuEl.className = 'w-ctx-menu w-apidebug-ctx-menu';
    document.body.appendChild(ctxMenuEl);
    ctxMenuEl.addEventListener('mousedown', (e) => {
      // 与 whistle ContextMenu 一致：菜单内点击不让输入框失焦
      if (e.target.nodeName !== 'INPUT') e.preventDefault();
    });
    ctxMenuEl.addEventListener('contextmenu', (e) => e.preventDefault());
    ctxMenuEl.addEventListener('click', onCtxMenuClick);
    return ctxMenuEl;
  }
  function ctxPosition(e, menuWidth, menuHeight) {
    let left = e.pageX;
    let top = e.pageY;
    const doc = document.documentElement;
    if (left + menuWidth - window.scrollX >= doc.clientWidth) {
      left = Math.max(left - menuWidth, window.scrollX + 1);
    }
    if (top + menuHeight - window.scrollY >= doc.clientHeight - 25) {
      top = Math.max(top - menuHeight, window.scrollY + 1);
    }
    return { left, top };
  }
  function ctxItem(name, action, extra) {
    return Object.assign({ name, action }, extra || {});
  }
  function buildCtxItems(type, id) {
    const help = ctxItem('帮助', 'ctx-help', { sep: true });
    if (type === 'collection') {
      const c = state.collections.find((x) => x.id === id);
      const name = c ? c.name : '';
      const list = state.colReqs[id] || [];
      return [
        { name: 'Actions', list: [
          ctxItem('复制名称', 'ctx-copy', { copyText: name, copyLabel: '集合名称' }),
          ctxItem('复制请求列表', 'ctx-copy', { copyText: list.map((r) => `${r.method} ${r.name}`).join('\n'), copyLabel: '请求列表' }),
          ctxItem('展开 / 折叠', 'toggle-collection', { id })
        ] },
        ctxItem('新建子集合', 'new-sub-collection', { id }),
        ctxItem('新建请求', 'new-request-blank', { id }),
        ctxItem('重命名', 'edit-collection', { id }),
        ctxItem('删除', 'del-collection', { id, confirm: '确认删除集合?' }),
        ctxItem('导入 cURL', 'new-request-curl', { id }),
        ctxItem('导出集合', 'ctx-export-collection', { id }),
        help
      ];
    }
    if (type === 'request') {
      const r = findRequest(id);
      return [
        { name: 'Actions', list: [
          ctxItem('复制名称', 'ctx-copy', { copyText: r ? r.name : '', copyLabel: '请求名称' }),
          ctxItem('复制 URL', 'ctx-copy', { copyText: r ? r.url : '', copyLabel: '请求 URL' })
        ] },
        ctxItem('载入', 'load-request', { id }),
        ctxItem('重命名', 'edit-request', { id }),
        ctxItem('删除', 'del-request', { id, confirm: '确认删除请求?' }),
        help
      ];
    }
    if (type === 'env') {
      const e = state.environments.find((x) => x.id === id);
      const name = e ? e.name : '';
      const active = !!e && state.envIds.includes(e.id);
      return [
        { name: 'Actions', list: [
          ctxItem('复制名称', 'ctx-copy', { copyText: name, copyLabel: '环境名称' }),
          ctxItem('复制变量', 'ctx-copy', { copyText: JSON.stringify((e && e.variables) || [], null, 2), copyLabel: '环境变量' })
        ] },
        ctxItem(active ? '取消启用' : '启用', 'select-env', { id }),
        ctxItem('新建环境', 'new-env'),
        ctxItem('重命名', 'edit-env-name', { id }),
        ctxItem('编辑变量', 'edit-env', { id }),
        ctxItem('删除', 'del-env', { id, confirm: '确认删除环境?' }),
        help
      ];
    }
    // 列表空白处：与 rules 一样给出 Create / Import / Export / Help
    const common = [
      ctxItem('导出全部', 'ctx-export-all'),
      ctxItem('导入数据', 'ctx-import', { confirm: '确认导入(覆盖全部数据)?' }),
      help
    ];
    if (state.sideTab === 'environments') return [ctxItem('新建环境', 'new-env')].concat(common);
    return [
      { name: 'Actions', list: [ctxItem('展开全部', 'ctx-expand-all'), ctxItem('折叠全部', 'ctx-collapse-all')] },
      ctxItem('新建集合', 'new-collection')
    ].concat(common);
  }
  function renderCtxItem(item) {
    const cls = ['w-ctx-item', item.sep ? 'w-ctx-item-sep' : '', item.list ? 'w-ctx-sub-list' : ''].filter(Boolean).join(' ');
    return `<li class="${cls}" data-action="${esc(item.action || '')}" data-id="${esc(item.id || '')}"
        data-copy-text="${esc(item.copyText || '')}" data-copy-label="${esc(item.copyLabel || '')}"
        data-confirm="${esc(item.confirm || '')}">
        <label class="w-ctx-item-tt">${esc(item.name)}</label>
        ${item.list ? '<span class="glyphicon glyphicon-play"></span>' : ''}
        ${item.list ? `<ul class="w-ctx-list">${item.list.map(renderCtxItem).join('')}</ul>` : ''}
      </li>`;
  }
  function renderCtxMenu(items, pos) {
    const el = getCtxMenuEl();
    ctxConfirmAction = '';
    el.innerHTML = `<ul class="w-ctx-list">${items.map(renderCtxItem).join('')}</ul>`;
    el.style.left = `${pos.left}px`;
    el.style.top = `${pos.top}px`;
    el.style.display = '';
  }
  function showCtxMenu(type, id, e) {
    const items = buildCtxItems(type, id);
    renderCtxMenu(items, ctxPosition(e, 110, items.length * 30 + 10));
  }
  function hideCtxMenu() {
    if (ctxMenuEl) ctxMenuEl.style.display = 'none';
    ctxConfirmAction = '';
  }
  async function runCtxAction(action, li) {
    const id = li.dataset.id;
    switch (action) {
      case 'ctx-help': return toast('右键集合 / 请求 / 环境可新建、重命名、启用、删除、导入导出');
      case 'ctx-copy': return copyText(li.dataset.copyText, li.dataset.copyLabel || '内容');
      case 'ctx-export-all': {
        downloadJson('whistle-api-export.json', await api.exportData());
        return toast('已导出全部数据');
      }
      case 'ctx-export-collection': {
        const c = state.collections.find((x) => x.id === id);
        if (!c) return;
        const ids = descendantIds(id);
        // 请求按集合目录懒加载，导出时按需读取各集合目录下的请求文件
        // 请求对象不带 collectionId，导出按集合分组（键为集合 id）
        const requestsByCollection = {};
        await Promise.all([...ids].map(async (cid) => {
          requestsByCollection[cid] = await api.requests(cid);
        }));
        downloadJson(`whistle-api-${c.name}.json`, {
          collections: state.collections.filter((x) => ids.has(x.id)),
          requestsByCollection,
        });
        return toast('集合已导出');
      }
      case 'ctx-import': return pickImportFile();
      case 'ctx-expand-all':
      case 'ctx-collapse-all': {
        state.collapsed = {};
        if (action === 'ctx-collapse-all') {
          state.collections.forEach((c) => { state.collapsed[c.id] = true; });
        } else {
          // 展开全部＝逐个集合目录读取请求文件
          await Promise.all(state.collections.map((c) => loadCollectionRequests(c.id)));
          syncRequestsView();
        }
        localStorage.setItem('wApidebugCollapsed', JSON.stringify(state.collapsed));
        return renderSidebar();
      }
      case 'edit-request':
        state.editReqId = id;
        renderSidebar();
        if ($('req-rename-input')) { $('req-rename-input').focus(); $('req-rename-input').select(); }
        return;
      case 'edit-env-name':
        state.editEnvNameId = id;
        renderSidebar();
        if ($('env-rename-input')) { $('env-rename-input').focus(); $('env-rename-input').select(); }
        return;
      default: return handleAction(action, id, li, null, true);
    }
  }
  async function onCtxMenuClick(e) {
    e.preventDefault();
    const li = e.target.closest('li.w-ctx-item');
    if (!li || li.classList.contains('w-ctx-sub-list')) return;
    const action = li.dataset.action;
    if (!action) return;
    // 与列表按钮的 needConfirm 等价：删除 / 导入在菜单内做二次确认
    if (li.dataset.confirm && ctxConfirmAction !== action) {
      ctxConfirmAction = action;
      const label = li.querySelector('label');
      label.textContent = li.dataset.confirm;
      li.classList.add('w-ctx-confirm');
      return;
    }
    hideCtxMenu();
    try { await runCtxAction(action, li); } catch (err) { toast(err.message, true); }
  }

  root.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('#side-body')) return;
    e.preventDefault();
    e.stopPropagation();
    const node = e.target.closest('[data-ctx]');
    showCtxMenu(node ? node.dataset.ctx : 'blank', node ? node.dataset.id : '', e);
  });
  document.addEventListener('mousedown', (e) => {
    if (ctxMenuEl && !e.target.closest('.w-apidebug-ctx-menu')) hideCtxMenu();
  });
  document.addEventListener('click', (e) => {
    if (ctxMenuEl && !e.target.closest('.w-apidebug-ctx-menu')) hideCtxMenu();
  });
  window.addEventListener('resize', hideCtxMenu);
  window.addEventListener('blur', hideCtxMenu);
  $('side-body').addEventListener('scroll', hideCtxMenu);

  // ------------------------------ 事件委托 ------------------------------
  // 左键按钮与右键菜单共用同一套动作实现；confirmed=true 表示右键菜单内已做过二次确认
  async function handleAction(action, id, el, e, confirmed = false) {
    try {
      switch (action) {
        /* 集合 */
        case 'new-collection':
          state.showNewCollection = true; state.newCollectionParentId = '';
          renderSidebar(); $('col-new-name').focus();
          break;
        case 'new-sub-collection':
          state.showNewCollection = true; state.newCollectionParentId = id;
          renderSidebar(); $('col-new-name').focus();
          break;
        case 'col-new-cancel':
          state.showNewCollection = false; state.newCollectionParentId = '';
          renderSidebar();
          break;
        case 'col-new-confirm': {
          const name = $('col-new-name').value.trim();
          if (!name) return toast('请填写集合名称', true);
          const parentId = state.newCollectionParentId || '';
          await api.addCollection({ name, parentId: parentId || null });
          state.showNewCollection = false; state.newCollectionParentId = '';
          await loadAll();
          toast(parentId ? '子集合已创建' : '集合已创建');
          break;
        }
        case 'edit-collection':
          state.editColId = id;
          renderSidebar();
          if ($('col-rename-input')) { $('col-rename-input').focus(); $('col-rename-input').select(); }
          break;
        case 'col-rename-cancel':
          state.editColId = ''; renderSidebar();
          break;
        case 'col-rename-confirm':
          await commitColRename(id);
          break;
        case 'req-rename-cancel':
          state.editReqId = ''; renderSidebar();
          break;
        case 'req-rename-confirm':
          await commitReqRename(id);
          break;
        case 'env-rename-cancel':
          state.editEnvNameId = ''; renderSidebar();
          break;
        case 'env-rename-confirm':
          await commitEnvRename(id);
          break;
        case 'del-collection': {
          const ids = descendantIds(id);
          if (ids.has(state.editColId)) state.editColId = '';
          if (ids.has(state.curlPanel)) state.curlPanel = '';
          await api.delCollection(id);
          if (ids.has(currentCollectionId())) {
            state.current = { method: 'GET', url: '', headers: '', params: [], body: emptyBody('none') };
            state.curColId = '';
          }
          await loadAll(); renderEditor(); renderSaveBox(true);
          break;
        }
        case 'del-request':
          if (e) e.stopPropagation();
          await api.delRequest(id);
          if (state.current.id === id) {
            state.current = { method: 'GET', url: '', headers: '', params: [], body: emptyBody('none') };
            state.curColId = '';
          }
          await loadAll(); renderEditor();
          break;
        case 'load-request': {
          const found = findRequestEntry(id);
          const item = found ? found.req : await api.request(`/requests/${encodeURIComponent(id)}`);
          if (item) {
            state.current = JSON.parse(JSON.stringify(item));
            delete state.current.collectionId;
            // 请求归属集合来自其所在集合目录；未在已展开目录中找到时保留当前集合
            state.curColId = found ? found.collectionId : state.curColId;
            renderEditor(); renderSaveBox(true); renderSidebar();
            const list = currentResponses();
            if (list.length) playExample(list[0]);
            else { state.response = null; renderResponse(); }
          }
          break;
        }
        case 'toggle-collection': {
          const expand = !!state.collapsed[id];
          if (expand) {
            // 展开时查询该集合目录下的所有请求文件（每次展开都实时读目录，外部修改可立即呈现）
            const list = await loadCollectionRequests(id);
            const c = state.collections.find((x) => x.id === id);
            if (c) c.requestCount = list.length;
            syncRequestsView();
          }
          state.collapsed[id] = !expand;
          localStorage.setItem('wApidebugCollapsed', JSON.stringify(state.collapsed));
          renderSidebar();
          break;
        }
        case 'new-request-blank':
          clearForNewRequest();
          state.current = { method: 'GET', url: '', headers: '', params: [], body: emptyBody('none') };
          state.curColId = id;
          state.curlPanel = '';
          renderEditor(); renderSaveBox(true); renderSidebar();
          break;
        case 'new-request-curl':
          state.curlPanel = state.curlPanel === id ? '' : id;
          renderSidebar();
          if ($('curl-input')) $('curl-input').focus();
          break;
        case 'curl-close':
          state.curlPanel = ''; renderSidebar();
          break;
        case 'curl-import': {
          const text = $('curl-input') ? $('curl-input').value : '';
          if (!text.trim()) return toast('请粘贴 cURL 命令', true);
          try { clearForNewRequest(); applyCurlImport(text, id); }
          catch (err) { return toast(err.message, true); }
          state.curlPanel = '';
          renderSidebar();
          toast('已导入 cURL，请确认保存');
          break;
        }
        /* 环境 */
        case 'new-env': state.showNewEnv = true; renderSidebar(); $('env-new-name').focus(); break;
        case 'env-new-cancel': state.showNewEnv = false; renderSidebar(); break;
        case 'env-new-confirm': {
          const name = $('env-new-name').value.trim();
          if (!name) return toast('请填写环境名称', true);
          await api.addEnvironment({ name, variables: [] });
          state.showNewEnv = false;
          await loadAll();
          toast('环境已创建');
          break;
        }
        case 'select-env':
          toggleEnv(id);
          break;
        case 'edit-env':
          showEnvPane(id);
          break;
        case 'env-save': {
          const kv = root.querySelector('.kv[data-kv="env"]');
          if (kv) syncKv(kv, 'env');
          await api.updateEnvironment(id, { variables: state.editEnvVars });
          await loadAll();
          toast('变量已保存');
          break;
        }
        case 'del-env':
          await api.delEnvironment(id);
          if (state.envIds.includes(id)) { state.envIds = state.envIds.filter((x) => x !== id); saveEnvIds(); }
          if (state.envId === id) { state.envId = ''; saveEnvId(); }
          if (state.activeEnvId === id) hideEnvPane();
          await loadAll();
          break;
        /* 键值表 */
        case 'kv-add': {
          const kv = el.closest('.kv');
          if (!kv) break;
          syncKv(kv, kv.dataset.kv);
          kvItems(kv.dataset.kv).push({ key: '', value: '', remark: '', enabled: true, type: 'text', fileName: '', contentType: '', content: '' });
          if (kv.dataset.kv === 'params') { renderKvPanels(); syncParamsToUrl(); }
          else if (kv.dataset.kv === 'headers') renderKvPanels();
          else if (kv.dataset.kv === 'body') renderBodyEditor();
          else renderEnvPane();
          break;
        }
        case 'kv-del': {
          e.stopPropagation();
          const kv = el.closest('.kv');
          if (!kv) break;
          syncKv(kv, kv.dataset.kv);
          kvItems(kv.dataset.kv).splice(Number(el.dataset.index), 1);
          if (kv.dataset.kv === 'params') { renderKvPanels(); syncParamsToUrl(); }
          else if (kv.dataset.kv === 'headers') renderKvPanels();
          else if (kv.dataset.kv === 'body') renderBodyEditor();
          else renderEnvPane();
          break;
        }
        case 'kv-import-toggle': {
          const kind = el.dataset.kind;
          state.kvImport = state.kvImport === kind ? '' : kind;
          state.kvImportText = '';
          if (kind === 'params' || kind === 'headers') renderKvPanels();
          else if (kind === 'body') renderBodyEditor();
          else if (kind === 'env') renderEnvPane();
          if (state.kvImport) {
            const box = root.querySelector('.kv-import-input');
            if (box) box.focus();
          }
          break;
        }
        case 'kv-import-do':
          applyKvImport(el.dataset.kind);
          break;
        /* 返回数据（响应示例） */
        case 'load-example': {
          const ex = currentResponses().find((x) => x.id === id);
          if (ex) playExample(ex);
          break;
        }
        case 'add-example':
          state.examplePanel = true;
          renderExamples();
          if ($('example-name')) $('example-name').focus();
          break;
        case 'example-cancel':
          state.examplePanel = false;
          renderExamples();
          break;
        case 'example-save': {
          const input = $('example-name');
          const name = input ? input.value.trim() : '';
          if (!name) return toast('请填写返回数据名称', true);
          const ex = exampleFromResponse(state.response);
          ex.name = name;
          state.examplePanel = false;
          await saveExamples([...currentResponses(), ex]);
          toast('返回数据已保存');
          break;
        }
        case 'del-example':
          e.stopPropagation();
          if (!confirmed && !needConfirm(el, '确认?')) break;
          await saveExamples(currentResponses().filter((x) => x.id !== id));
          clearResponse();
          toast('返回数据已删除');
          break;
        /* 历史 */
        case 'clear-history':
          if (!confirmed && !needConfirm(el)) break;
          await api.clearHistory();
          state.history = [];
          renderSidebar();
          break;
        case 'load-history': {
          // 列表是轻量摘要（不含响应体），点击时取详情再回放
          const h = await api.historyDetail(id);
          state.response = h;
          state.exampleId = '';
          renderResponse();
          loadFromRecord(h.request); // 内部 renderEditor() 会重置回放态并重渲染返回数据条
          break;
        }
        default: break;
      }
    } catch (err) { toast(err.message, true); }
  }

  root.addEventListener('click', (e) => {
    const tab = e.target.closest('#side-tabs .tab');
    if (tab) { state.sideTab = tab.dataset.tab; hideEnvPane(); return renderSidebar(); }
    const rtab = e.target.closest('#req-tabs .tab');
    if (rtab) {
      state.reqTab = rtab.dataset.reqTab;
      root.querySelectorAll('#req-tabs .tab').forEach((t) => t.classList.toggle('active', t === rtab));
      root.querySelectorAll('.req-panel').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== state.reqTab));
      return;
    }
    const restab = e.target.closest('#res-tabs .tab');
    if (restab) { state.resTab = restab.dataset.resTab; return renderResponse(); }
    const el = e.target.closest('[data-action]');
    if (el) return handleAction(el.dataset.action, el.dataset.id, el, e);
    // 与 rules / values 列表一致：点击集合分组行的任意位置即可展开 / 折叠
    // （小箭头自带 data-action，会走上面的分支；重命名输入态不触发折叠，避免丢焦点）
    const group = e.target.closest('.group-title[data-ctx="collection"]');
    if (group && !group.querySelector('input')) {
      return handleAction('toggle-collection', group.dataset.id, group, e);
    }
    // 点击环境行 → 右侧展示该环境的变量（与集合「点请求 → 右侧展示请求」一致）
    const envRow = e.target.closest('.env-row');
    if (envRow && !e.target.closest('input, button, [data-action]')) {
      const env = envRow.closest('.env-item[data-ctx="env"]');
      if (env) return showEnvPane(env.dataset.id);
    }
  });

  // 输入同步（不重渲染，避免丢失焦点）
  root.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'body-content') { state.body.content = t.value; return; }
    if (t.id === 'url') { syncUrlToParams(); return; }
    if (t.classList.contains('kv-import-input')) { state.kvImportText = t.value; return; }
    const kv = t.closest('.kv');
    if (kv) { syncKv(kv, kv.dataset.kv); if (kv.dataset.kv === 'params') syncParamsToUrl(); }
  });
  root.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.id === 'env-select') {
      selectEnv(t.value);
      return;
    }
    if (t.id === 'body-mode') {
      const prev = state.body;
      state.body = emptyBody(t.value);
      // 同类的文本/表格内容尽量保留
      if (['json', 'text', 'raw'].includes(t.value) && ['json', 'text', 'raw'].includes(prev.mode)) state.body.content = prev.content || '';
      if (['urlencoded', 'form-data'].includes(t.value) && ['urlencoded', 'form-data'].includes(prev.mode)) state.body.fields = prev.fields || [];
      renderBodyEditor();
      return;
    }
    if (t.classList.contains('kv-type')) {
      const kv = t.closest('.kv');
      syncKv(kv, kv.dataset.kv);
      const item = kvItems(kv.dataset.kv)[Number(t.dataset.index)];
      if (item) item.type = t.value;
      renderBodyEditor();
      return;
    }
    if (t.classList.contains('kv-file')) {
      const kv = t.closest('.kv');
      syncKv(kv, kv.dataset.kv);
      const item = kvItems(kv.dataset.kv)[Number(t.dataset.index)];
      const file = t.files && t.files[0];
      if (item && file) {
        item.content = await fileToBase64(file);
        item.fileName = file.name;
        item.contentType = file.type || 'application/octet-stream';
        renderBodyEditor();
      }
      return;
    }
    if (t.id === 'body-file') {
      const file = t.files && t.files[0];
      if (file) {
        state.body.content = await fileToBase64(file);
        state.body.fileName = file.name;
        state.body.contentType = file.type || 'application/octet-stream';
        renderBodyEditor();
      }
      return;
    }
    // 集合 / 环境 / 请求名称由「确定」或回车提交，不走 change 自动保存
    if (t.classList.contains('col-name') || t.classList.contains('env-rename-input') || t.classList.contains('item-name')) return;
    const kv = t.closest('.kv');
    if (kv) { syncKv(kv, kv.dataset.kv); if (kv.dataset.kv === 'params') syncParamsToUrl(); }
  });

  $('send').addEventListener('click', doSend);
  $('save-confirm').addEventListener('click', doSave);
  $('copy-response').addEventListener('click', () => {
    if (!state.response) return toast('尚未发送请求', true);
    const text = responseText();
    if (!text) return toast('当前响应内容为空', true);
    return copyText(text, state.resTab === 'headers' ? '响应头' : '响应体');
  });
  $('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSend(); });
  // 重命名输入框：回车提交、Esc 取消（DOM 会被 renderSidebar 重建，用委托）
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideCtxMenu();
    const id = e.target.id;
    if (id !== 'col-rename-input' && id !== 'env-rename-input' && id !== 'req-rename-input') return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (id === 'col-rename-input') commitColRename(state.editColId);
      else if (id === 'env-rename-input') commitEnvRename(state.editEnvNameId);
      else commitReqRename(state.editReqId);
    } else if (e.key === 'Escape') {
      state.editColId = '';
      state.editEnvNameId = '';
      state.editReqId = '';
      renderSidebar();
    }
  });

  renderEditor();
  renderResponse();
  loadAll();
  // 在 Settings 中切换数据保存目录后，重新拉取集合/请求/环境/历史
  window.addEventListener('apidebug-settings-changed', () => loadAll());
};
