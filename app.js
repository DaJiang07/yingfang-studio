// 影坊 Studio 维护期兼容脚本：零网络请求、零下载与交互旁路，兼容浏览器旧缓存 HTML。
(function () {
  'use strict';
  var NOTICE = '影坊 Studio 正在升级维护，暂时停止新安装和在线更新。已安装用户无需卸载，请保留本地项目。';

  function byId(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }

  function setText(id, text) {
    var el = byId(id);
    if (el) el.textContent = text;
  }

  function hide(id) {
    var el = byId(id);
    if (el) el.hidden = true;
  }

  function disableLink(id) {
    var el = byId(id);
    if (!el) return;
    el.removeAttribute('href');
    el.setAttribute('aria-disabled', 'true');
    if (el.classList) el.classList.add('disabled');
  }

  function disableButton(id) {
    var el = byId(id);
    if (!el) return;
    el.disabled = true;
    el.setAttribute('aria-disabled', 'true');
  }

  function applyMaintenanceFallback() {
    try {
      disableLink('download-btn');
      disableLink('footer-download-btn');
      disableLink('nav-download-btn');
      disableButton('copy-link-btn');
      disableButton('copy-sha-btn');
      disableButton('copy-ps-btn');
      disableButton('cmd-open-btn');

      hide('checksum-row');
      hide('hot-update-hint');
      hide('cmd-modal');
      hide('verify-dropzone');
      hide('history-toggle');
      hide('history-list');
      hide('faq');

      setText('nav-version', '升级维护中');
      setText('hero-eyebrow-text', '影坊 Studio · 升级维护中');
      setText('download-btn-sub', '暂停下载（升级维护中）');
      setText('footer-download-sub', '暂停下载（升级维护中）');
      setText('sync-badge', '升级维护中');
      setText('meta-latest-version', '—');
      setText('meta-installer-info', '暂停下载');
      setText('release-notes', NOTICE);
      setText('footer-sync-meta', '升级维护中');

      var statusEl = byId('status-error');
      if (statusEl) {
        statusEl.textContent = NOTICE;
        statusEl.hidden = false;
      }
    } catch (_) {
      // 维护期兼容脚本在无 DOM 环境下静默无操作
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', applyMaintenanceFallback);
    } else {
      applyMaintenanceFallback();
    }
  }
})();
