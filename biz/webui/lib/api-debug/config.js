const path = require('path');
const dataSettings = require('../../../../lib/data-settings');

// API 调试不再单独配置目录：统一由全局数据目录派生 <dataRoot>/api-debug
function getDataDir() {
  return path.join(dataSettings.getDataRoot(), 'api-debug');
}

module.exports = {
  name: 'whistle-api-debug',
  version: '1.0.0',
  getDataDir,
  requestTimeout: Number(process.env.WHISTLE_API_DEBUG_TIMEOUT || 15000),
  maxBodySize: Number(process.env.WHISTLE_API_DEBUG_MAX_BODY || 2 * 1024 * 1024),
  maxHistory: Number(process.env.WHISTLE_API_DEBUG_MAX_HISTORY || 500),
  // 可选：把调试请求转发给指定代理（如 whistle 自身或其他代理）；默认直连
  whistleProxy: process.env.WHISTLE_API_DEBUG_PROXY || '',
};
