// 「API调试」面板资源加载器。
// 面板使用原生 JS/CSS，直接挂载到 WebUI 的 DOM 节点中，不走 iframe、也不进 webpack 打包。
var BASE = 'apidebug/';
var mounted = false;
var apiLoaded = false;
var appLoaded = false;
var settingsLoaded = false;

function head() {
  return document.getElementsByTagName('head')[0];
}

function addStyle() {
  if (document.getElementById('w-apidebug-style')) {
    return;
  }
  var link = document.createElement('link');
  link.id = 'w-apidebug-style';
  link.rel = 'stylesheet';
  link.href = BASE + 'style.css';
  head().appendChild(link);
}

function addScript(src, cb) {
  var script = document.createElement('script');
  script.src = BASE + src;
  script.onload = cb;
  script.onerror = cb;
  head().appendChild(script);
}

function loadApi(cb) {
  if (apiLoaded) return cb();
  apiLoaded = true;
  addScript('api.js', cb);
}

exports.mount = function (root) {
  if (!root || mounted) {
    return;
  }
  mounted = true;
  addStyle();
  loadApi(function () {
    if (appLoaded) {
      if (window.mountApidebug) window.mountApidebug(root);
      return;
    }
    appLoaded = true;
    addScript('app.js', function () {
      if (window.mountApidebug) {
        window.mountApidebug(root);
      }
    });
  });
};

// 数据保存目录设置面板（注入 Rules Settings 弹窗），不触碰 whistle 原有设置项
exports.mountSettings = function (root) {
  if (!root) {
    return;
  }
  addStyle();
  var start = function () {
    if (window.mountApidebugSettings) {
      window.mountApidebugSettings(root);
    }
  };
  if (settingsLoaded) return start();
  settingsLoaded = true;
  loadApi(function () {
    addScript('settings.js', start);
  });
};
