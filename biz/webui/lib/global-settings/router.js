/**
 * 全局设置：统一的数据保存目录。
 * 目录布局：<dataRoot>/{rules,values,properties,certs,api-debug}
 * 与 whistle 原有 network / rules / values 等 Settings 完全独立，不影响其功能。
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const express = require('express');
const bodyParser = require('body-parser');
const dataSettings = require('../../../../lib/data-settings');
const storage = require('../api-debug/storage');
const collectionStore = require('../api-debug/collectionStore');
const { createError, wrap } = require('../api-debug/util');

const router = express.Router();
router.use(bodyParser.json({ limit: '1mb' }));

function payload() {
  return {
    dataDir: dataSettings.getDataRoot(),
    defaultDataDir: dataSettings.getDefaultRoot(),
    envDir: dataSettings.getEnvDir() || null,
    envLocked: dataSettings.isEnvLocked(),
    settingsFile: dataSettings.getSettingsFile(),
    modules: dataSettings.getModules(),
  };
}

// 只补不覆盖：切换目录时把旧数据复制到新目录，绝不删除或覆盖已有文件
async function copyTree(src, dest, counter) {
  if (!fs.existsSync(src)) return;
  const st = await fsp.stat(src).catch(() => null);
  if (!st || !st.isDirectory()) return;
  await fsp.mkdir(dest, { recursive: true });
  const entries = await fsp.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyTree(from, to, counter);
    } else if (entry.isFile() && !fs.existsSync(to)) {
      try { await fsp.copyFile(from, to); counter.n++; } catch (e) { /* 单文件失败不影响切换 */ }
    }
  }
}

async function copyModules(from, to) {
  const counter = { n: 0 };
  for (const name of dataSettings.MODULES) {
    await copyTree(path.join(from, name), path.join(to, name), counter);
  }
  // 兼容旧版：API 调试数据曾独立放在 <whistleRoot>/api-debug
  const legacy = path.join(dataSettings.getWhistleRoot(), 'api-debug');
  if (legacy !== path.join(from, 'api-debug')) {
    await copyTree(legacy, path.join(to, 'api-debug'), counter);
  }
  return counter.n;
}

router.get('/', wrap(async (req, res) => res.json(payload())));

router.put('/', wrap(async (req, res) => {
  if (dataSettings.isEnvLocked()) {
    throw createError(400, 'ENV_LOCKED', '数据保存目录由环境变量 WHISTLE_DATA_DIR 指定，不能在设置中修改');
  }
  const input = req.body && req.body.dataDir;
  let target;
  try {
    target = dataSettings.validate(
      input === undefined || input === null || String(input).trim() === ''
        ? dataSettings.getDefaultRoot() : input);
  } catch (err) {
    throw createError(400, 'INVALID_DATA_DIR', err.message);
  }
  const oldRoot = dataSettings.getDataRoot();
  const changed = target !== oldRoot;
  const copied = changed ? await copyModules(oldRoot, target) : 0;
  dataSettings.setDataRoot(target);
  // API 调试的存储是自研的，可以立即切到新目录；whistle 原生 rules/values/properties/certs
  // 的 Storage 与证书在进程启动时绑定目录，须重启 whistle 后才会生效。
  const apiDebugDir = path.join(target, 'api-debug');
  await Promise.all([storage.setDir(apiDebugDir), collectionStore.setDir(apiDebugDir)]);
  res.json({ ...payload(), copied, changed, needRestart: changed });
}));

router.use((req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `接口不存在: ${req.method} ${req.path}` } });
});

router.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status === 500) console.error('[global-settings]', err);
  res.status(status).json({
    error: {
      code: err.code || (status === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST'),
      message: status === 500 ? '服务内部错误' : err.message,
    },
  });
});

module.exports = router;
