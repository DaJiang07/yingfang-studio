// 影坊 Studio 静态下载官网自动同步脚本
// 每次发版只需往腾讯云 COS stable/ 上传新的 manifest.json（与热更包），官网自动刷新版本号与更新日志。
const UPDATE_BASE = 'https://yingfang-update-1301608450.cos.ap-shanghai.myqcloud.com/stable';

const $ = (id) => document.getElementById(id);

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function compareSemver(a, b) {
  const parse = (v) => String(v || '0.0.0').split('-')[0].split('.').map((x) => Number(x) || 0);
  const la = parse(a);
  const lb = parse(b);
  for (let i = 0; i < 3; i += 1) {
    if (la[i] !== lb[i]) return la[i] > lb[i] ? 1 : -1;
  }
  return 0;
}

function resolveDownloadUrl(rawUrl) {
  if (!rawUrl) return '';
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl;
  return `${UPDATE_BASE.replace(/\/$/, '')}/${String(rawUrl).replace(/^\/+/, '')}`;
}

async function fetchJson(url) {
  const sep = url.includes('?') ? '&' : '?';
  const bust = `${url}${sep}t=${Math.floor(Date.now() / 60000)}`;
  const res = await fetch(bust, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function wireCopyChecksum(sha256) {
  const row = $('checksum-row');
  const code = $('meta-sha256');
  const btn = $('copy-sha-btn');
  if (!sha256 || !row || !code || !btn) return;
  code.textContent = sha256;
  row.hidden = false;
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(sha256);
      btn.textContent = '已复制';
      setTimeout(() => { btn.textContent = '复制校验码'; }, 2000);
    } catch (_) {
      btn.textContent = '请手动复制';
    }
  });
}

async function init() {
  const navVersion = $('nav-version');
  const downloadBtn = $('download-btn');
  const downloadSub = $('download-btn-sub');
  const latestEl = $('meta-latest-version');
  const builtAtEl = $('meta-built-at');
  const installerEl = $('meta-installer-info');
  const hotSizeEl = $('meta-hot-size');
  const notesEl = $('release-notes');
  const syncBadge = $('sync-badge');
  const hotHint = $('hot-update-hint');
  const statusWarn = $('status-error');

  const [manifestRes, downloadRes] = await Promise.allSettled([
    fetchJson(`${UPDATE_BASE}/manifest.json`),
    fetchJson(`${UPDATE_BASE}/download.json`),
  ]);

  const manifest = manifestRes.status === 'fulfilled' ? manifestRes.value : null;
  const download = downloadRes.status === 'fulfilled' ? downloadRes.value : null;

  if (manifest) {
    const v = `v${manifest.version}`;
    navVersion.textContent = v;
    latestEl.textContent = v;
    builtAtEl.textContent = formatDate(manifest.built_at);
    const hotBytes = manifest.schema === 2 ? manifest.layers?.code?.size : manifest.size;
    hotSizeEl.textContent = hotBytes ? `${formatBytes(hotBytes)}（增量）` : '—';
    notesEl.textContent = (manifest.notes && String(manifest.notes).trim())
      ? String(manifest.notes).trim()
      : `当前最新版本 ${v}，包含常规体验与稳定性改进。`;
    syncBadge.textContent = `已同步 · ${v}`;
  } else {
    navVersion.textContent = 'Windows x64';
    syncBadge.textContent = '等待发布源同步';
  }

  if (download && download.url) {
    const href = resolveDownloadUrl(download.url);
    const kindLabel = download.kind === 'portable' ? '便携版' : '安装向导';
    const sizeText = formatBytes(download.size);
    downloadBtn.href = href;
    downloadBtn.classList.remove('disabled');
    downloadSub.textContent = `v${download.version} · ${kindLabel} · ${sizeText}`;
    installerEl.textContent = `v${download.version} · ${sizeText}`;
    wireCopyChecksum(download.sha256);

    if (manifest && compareSemver(manifest.version, download.version) > 0) {
      const hotBytes = manifest.schema === 2 ? manifest.layers?.code?.size : manifest.size;
      hotHint.textContent = `当前最新热更版本为 v${manifest.version}；安装 v${download.version} 首装包后启动软件，即可自动通过 ${formatBytes(hotBytes)} 热更秒升至最新版。`;
      hotHint.hidden = false;
    }
  } else {
    downloadBtn.classList.add('disabled');
    downloadSub.textContent = '发布包上传就绪后自动开放下载';
  }

  if (!manifest && !download) {
    notesEl.textContent = '暂未读取到发布清单。请确认已将 manifest.json 与 download.json 上传至腾讯云 COS，并已开启存储桶跨域访问（CORS：允许 GET、来源 *）。';
    statusWarn.textContent = '未能连接发布源：若你是站长，请检查 COS 桶是否已上传文件并配置 CORS（GET / *）。';
    statusWarn.hidden = false;
  } else if (!download) {
    statusWarn.textContent = '已同步版本信息，正在等待上传首装包与 download.json。';
    statusWarn.hidden = false;
  }
}

init();
