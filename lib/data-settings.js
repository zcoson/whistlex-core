/**
 * 全局数据目录设置（whistle core 与 WebUI 共用）。
 *
 * 目录布局：
 *   <dataRoot>/rules、values、properties、certs、api-debug、custom_dirs
 * 配置本身放在 whistle 数据根目录 whistle-settings.json，不随 dataRoot 一起搬走，
 * 否则切换目录后会读不到配置。
 *
 * 优先级：WHISTLE_DATA_DIR 环境变量 > 全局设置文件 > 默认 <whistlePath>/.whistle
 */
var fs = require('fs');
var path = require('path');
var os = require('os');
var common = require('./util/common');

var WHISTLE_ROOT = common.getWhistlePath();
var SETTINGS_FILE = path.join(WHISTLE_ROOT, 'whistle-settings.json');
var DEFAULT_ROOT = path.join(WHISTLE_ROOT, '.whistle');
var MODULES = ['rules', 'values', 'properties', 'certs', 'api-debug'];

function expandHome(p) {
  var s = String(p == null ? '' : p).trim();
  if (s === '~') return os.homedir();
  if (s.indexOf('~/') === 0 || s.indexOf('~\\') === 0) return path.join(os.homedir(), s.slice(2));
  return s;
}

function normalize(p) {
  var s = expandHome(p);
  return s ? path.resolve(s) : '';
}

function readSettings() {
  try {
    var data = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch (e) {
    return {};
  }
}

function writeSettings(data) {
  fs.mkdirSync(WHISTLE_ROOT, { recursive: true });
  var tmp = SETTINGS_FILE + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, SETTINGS_FILE);
}

function getEnvDir() {
  return normalize(process.env.WHISTLE_DATA_DIR || '');
}

function isEnvLocked() {
  return !!getEnvDir();
}

function getDefaultRoot() {
  return DEFAULT_ROOT;
}

function getWhistleRoot() {
  return WHISTLE_ROOT;
}

function getSettingsFile() {
  return SETTINGS_FILE;
}

/**
 * 校验并预备目录：绝对路径、避开系统目录与 whistle 根目录、可创建且可写。
 * 返回规范化后的绝对路径。
 */
function validate(input) {
  var raw = expandHome(input);
  if (!raw) throw new Error('请填写数据保存目录');
  if (!path.isAbsolute(raw)) throw new Error('数据保存目录需为绝对路径（可用 ~ 开头）');
  var abs = path.resolve(raw);
  if (abs === path.parse(abs).root || abs === os.homedir() || abs === WHISTLE_ROOT) {
    throw new Error('数据保存目录不能是磁盘根目录、用户主目录或 whistle 数据根目录');
  }
  var forbidden = ['/System', '/usr', '/bin', '/sbin', '/etc', '/var', '/Library', '/Applications'];
  for (var i = 0; i < forbidden.length; i++) {
    var p = forbidden[i];
    if (abs === p || abs.indexOf(p + path.sep) === 0) {
      throw new Error('数据保存目录不能是系统目录');
    }
  }
  try {
    fs.mkdirSync(abs, { recursive: true });
    var probe = path.join(abs, '.w-data-dir-write-test-' + process.pid);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
  } catch (err) {
    throw new Error('数据保存目录不可写：' + err.message);
  }
  return abs;
}

// 启动时解析一次并缓存；运行期改设置通过 setDataRoot 同步更新内存
var current = getEnvDir() || normalize(readSettings().dataDir) || DEFAULT_ROOT;

// 只补不覆盖地复制目录树（用于一次性迁移旧版独立目录）
function copyTreeSync(src, dest) {
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) return;
  fs.mkdirSync(dest, { recursive: true });
  fs.readdirSync(src, { withFileTypes: true }).forEach(function (entry) {
    var from = path.join(src, entry.name);
    var to = path.join(dest, entry.name);
    if (entry.isDirectory()) return copyTreeSync(from, to);
    if (!entry.isFile() || fs.existsSync(to)) return;
    try { fs.copyFileSync(from, to); } catch (e) {}
  });
}

// 旧版 API 调试数据独立放在 <whistleRoot>/api-debug，现统一收拢到 <dataRoot>/api-debug。
// 只填缺失文件，不删除旧目录；必须在 api-debug Storage 初始化之前执行（config.js 加载时即完成）。
(function ensureLegacyLayout() {
  try {
    var dest = path.join(current, 'api-debug');
    var legacy = path.join(WHISTLE_ROOT, 'api-debug');
    if (legacy !== dest && fs.existsSync(legacy)) copyTreeSync(legacy, dest);
  } catch (e) {}
})();

function getDataRoot() {
  return current;
}

function getModules() {
  var result = {};
  MODULES.forEach(function (name) {
    result[name] = path.join(current, name);
  });
  return result;
}

function setDataRoot(dir) {
  var abs = validate(dir || DEFAULT_ROOT);
  current = abs;
  var data = readSettings();
  if (abs === DEFAULT_ROOT) delete data.dataDir;
  else data.dataDir = abs;
  writeSettings(data);
  return current;
}

module.exports = {
  getDataRoot: getDataRoot,
  getDefaultRoot: getDefaultRoot,
  getWhistleRoot: getWhistleRoot,
  getSettingsFile: getSettingsFile,
  getEnvDir: getEnvDir,
  isEnvLocked: isEnvLocked,
  getModules: getModules,
  validate: validate,
  setDataRoot: setDataRoot,
  MODULES: MODULES
};
