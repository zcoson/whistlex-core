// 全局设置面板：统一配置数据保存目录，各模块目录由该目录派生。
// 由 src/js/apidebug.js 动态加载，可同时挂载到 rules / values 等多个 Settings 弹窗内（非 iframe）。
// 不读写 whistle 原有 network / rules / values 等 Settings 的任何配置。
(function () {
  var MODULE_LABELS = {
    'rules': '规则 Rules',
    'values': '值 Values',
    'properties': '属性 Properties',
    'certs': '证书 Certs',
    'api-debug': 'API 调试'
  };

  var TEMPLATE = `
  <div class="ads-form">
    <div class="ads-row">
      <label class="ads-label" for="ads-dir">数据保存目录</label>
      <input id="ads-dir" class="ads-input" type="text" autocomplete="off" spellcheck="false"
             placeholder="绝对路径，可用 ~ 开头">
    </div>
    <div class="ads-hint">
      所有模块数据统一保存在该目录下，每个模块一个子目录（下表）。设置本身保存在 whistle 数据根目录，
      不随目录一起迁移；切换时旧目录数据会复制到新目录（只补不覆盖，不删除原数据）。
    </div>
    <div class="ads-section-title">模块目录</div>
    <div class="ads-modules" id="ads-modules"></div>
    <div class="ads-meta">默认目录：<code id="ads-default"></code></div>
    <div class="ads-meta">配置位置：<code id="ads-file"></code></div>
    <div class="ads-meta" id="ads-env"></div>
    <div class="ads-msg" id="ads-msg"></div>
    <div class="ads-actions">
      <button type="button" class="btn btn-primary" id="ads-save">保存</button>
      <button type="button" class="btn" id="ads-reset">恢复默认</button>
      <span class="ads-tip">留空保存即恢复默认目录</span>
    </div>
  </div>`;

  var panels = [];

  function createPanel(root) {
    var panel = { root: root, busy: false };

    function el(id) { return root.querySelector('#' + id); }
    function msg(text, isError) {
      var node = el('ads-msg');
      if (!node) return;
      node.textContent = text || '';
      node.className = 'ads-msg' + (text ? (isError ? ' ads-error' : ' ads-ok') : '');
    }
    function renderModules(modules) {
      var box = el('ads-modules');
      if (!box) return;
      box.innerHTML = Object.keys(MODULE_LABELS).map(function (key) {
        return '<div class="ads-module"><span class="ads-module-name">' + MODULE_LABELS[key] +
          '</span><code class="ads-module-path">' + (modules && modules[key] || '') + '</code></div>';
      }).join('');
    }

    panel.refresh = function () {
      return api.getSettings().then(function (s) {
        el('ads-dir').value = s.dataDir || '';
        el('ads-default').textContent = s.defaultDataDir || '';
        el('ads-file').textContent = s.settingsFile || '';
        renderModules(s.modules);
        var env = el('ads-env');
        if (s.envLocked) {
          env.textContent = '当前由环境变量 WHISTLE_DATA_DIR 指定：' + (s.envDir || '') + '，不能在设置中修改';
          env.classList.remove('hidden');
          el('ads-dir').disabled = true;
          el('ads-save').disabled = true;
          el('ads-reset').disabled = true;
        } else {
          env.textContent = '';
          env.classList.add('hidden');
          el('ads-dir').disabled = false;
          el('ads-save').disabled = false;
          el('ads-reset').disabled = false;
        }
        msg('');
      }).catch(function (err) { msg(err.message || '读取设置失败', true); });
    };

    function save(dir) {
      if (panel.busy) return;
      panel.busy = true;
      msg('保存中…');
      api.saveSettings({ dataDir: dir }).then(function (result) {
        panel.busy = false;
        el('ads-dir').value = result.dataDir;
        renderModules(result.modules);
        var copied = result.copied ? '，已复制 ' + result.copied + ' 个数据文件' : '';
        msg('已保存' + copied + (result.needRestart ? '。rules / values / properties / certs 需重启 whistle 后生效' : ''));
        try { window.dispatchEvent(new CustomEvent('apidebug-settings-changed')); } catch (e) {}
      }).catch(function (err) {
        panel.busy = false;
        msg(err.message || '保存失败', true);
      });
    }

    root.innerHTML = TEMPLATE;
    el('ads-save').addEventListener('click', function () {
      save(el('ads-dir').value.trim());
    });
    el('ads-reset').addEventListener('click', function () {
      el('ads-dir').value = '';
      save('');
    });
    el('ads-dir').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); save(el('ads-dir').value.trim()); }
    });
    panel.refresh();
    return panel;
  }

  window.mountApidebugSettings = function (root) {
    if (!root) return;
    for (var i = 0; i < panels.length; i++) {
      if (panels[i].root === root) {
        // 每次打开弹窗都重新读取，保证多个面板看到同一份最新设置
        panels[i].refresh();
        return;
      }
    }
    panels.push(createPanel(root));
  };
})();
