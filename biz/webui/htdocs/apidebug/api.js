// 与 whistle WebUI 同源部署：接口挂在 /cgi-bin/api-debug 下，由 whistle 统一鉴权。
// 若 whistle 配置了登录，沿用 cgi.js 的约定把 authorization 参数附加到每个请求。
const API_BASE = 'cgi-bin/api-debug';
const AUTH = new URLSearchParams(location.search).get('authorization');

window.api = {
  async request(path, options = {}) {
    let url = `${options.base || API_BASE}${path}`;
    if (AUTH) url += (url.indexOf('?') === -1 ? '?' : '&') + `authorization=${encodeURIComponent(AUTH)}`;
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw new Error(data.error?.message || `请求失败 (${res.status})`);
    }
    return data;
  },
  // 全局设置：统一的数据保存目录（不再是 API 调试单独设置）
  getSettings: () => api.request('/', { base: 'cgi-bin/global-settings' }),
  saveSettings: (body) => api.request('/', { method: 'PUT', body, base: 'cgi-bin/global-settings' }),
  collections: () => api.request('/collections'),
  addCollection: (body) => api.request('/collections', { method: 'POST', body }),
  updateCollection: (id, body) => api.request(`/collections/${encodeURIComponent(id)}`, { method: 'PUT', body }),
  delCollection: (id) => api.request(`/collections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // 请求对象不带 collectionId：读取按集合目录；新建 / 移动用查询参数 collectionId 指定目标集合
  requests: (collectionId) => api.request(`/requests${collectionId ? `?collectionId=${encodeURIComponent(collectionId)}` : ''}`),
  addRequest: (body, collectionId) => api.request(`/requests${collectionId ? `?collectionId=${encodeURIComponent(collectionId)}` : ''}`, { method: 'POST', body }),
  updateRequest: (id, body, collectionId) => api.request(`/requests/${id}${collectionId ? `?collectionId=${encodeURIComponent(collectionId)}` : ''}`, { method: 'PUT', body }),
  delRequest: (id) => api.request(`/requests/${id}`, { method: 'DELETE' }),
  send: (body) => api.request('/send', { method: 'POST', body }),
  history: () => api.request('/history'),
  historyDetail: (id) => api.request(`/history/${encodeURIComponent(id)}`),
  clearHistory: () => api.request('/history', { method: 'DELETE' }),
  environments: () => api.request('/environments'),
  addEnvironment: (body) => api.request('/environments', { method: 'POST', body }),
  updateEnvironment: (id, body) => api.request(`/environments/${id}`, { method: 'PUT', body }),
  delEnvironment: (id) => api.request(`/environments/${id}`, { method: 'DELETE' }),
  exportData: () => api.request('/export'),
  importData: (body) => api.request('/import', { method: 'POST', body }),
};
