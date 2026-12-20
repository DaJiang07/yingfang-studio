// 影坊 Studio 静态下载官网 · 实时同步 COS 发布源与交互控制
// 每次发版只需往腾讯云 COS stable/ 上传新的 manifest.json（与热更包），官网自动刷新版本号、三层热更体积与更新日志。
const UPDATE_BASE = 'https://yingfang-update-1301608450.cos.ap-shanghai.myqcloud.com/stable';

const $ = (id) => document.getElementById(id);

const state = {
  manifest: null,
  download: null,
  downloadHref: '',
  hashTarget: 'zip',
  demoSeed: 482910,
  demoSeeds: [482910],
  demoActiveSeedIdx: 0,
  demoAgentStatus: 'pending',
  publicOffer: null,
};

// 近期已发版里程碑（与 COS 实时最新 manifest 自动去重合并）
const BUILTIN_MILESTONES = [
  {
    version: '0.1.25',
    date: '2026-12-09',
    tag: '热更版',
    summary: '新增单条设定图/变体/首帧/视频换随机种子直连抽卡与历史版本任选；根治 Agent 摘要上限熔断、read 路径规范化与设置页初始化报错。',
  },
  {
    version: '0.1.24',
    date: '2026-12-09',
    tag: '正式首装包',
    summary: '修复同版本覆盖安装刷新逻辑与老前端无横幅原生弹窗兜底；托盘菜单新增检查更新与悬浮进度提示。',
  },
  {
    version: '0.1.23',
    date: '2026-12-09',
    tag: '大版本深审',
    summary: '桌面热更防锁死与旧版日志 GC、金镜像原子重装维护租约、60+ 模型适配器加固与设置页按 Tab 懒加载提速。',
  },
];

// =========================================================================
// 工具函数
// =========================================================================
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

const releaseVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const isReleaseVersion = value => typeof value === 'string' && releaseVersion.test(value);

function compareSemver(a, b) {
  const left = releaseVersion.exec(a);
  const right = releaseVersion.exec(b);
  for (let i = 1; i <= 3; i += 1) {
    if (left[i] !== right[i]) return Number(left[i]) - Number(right[i]);
  }
  if (!left[4] || !right[4]) return Number(!!right[4]) - Number(!!left[4]);
  const one = left[4].split('.');
  const two = right[4].split('.');
  for (let i = 0; i < Math.min(one.length, two.length); i += 1) {
    if (one[i] === two[i]) continue;
    const numA = /^\d+$/.test(one[i]);
    const numB = /^\d+$/.test(two[i]);
    if (numA && numB) return Number(one[i]) - Number(two[i]);
    if (numA !== numB) return numA ? -1 : 1;
    return one[i] > two[i] ? 1 : -1;
  }
  return one.length - two.length;
}

const isSize = value => Number.isSafeInteger(value) && value > 0;
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const isPackageName = value => typeof value === 'string' && /^[^\\/:*?"<>|\x00-\x1f]+\.(zip|exe)$/i.test(value);

// 官网只校验展示所需的元信息。热更签名和各层文件由桌面端实际验证。
function validManifest(m) {
  if (!isReleaseVersion(m?.version) || m.channel !== 'stable' || !isSize(m.min_launcher)
    || typeof m.signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(m.signature)
    || (m.runtime !== undefined && (typeof m.runtime !== 'string' || !/^v?\d+\.\d+\.\d+$/.test(m.runtime)))
    || (m.notes !== undefined && typeof m.notes !== 'string')
    || (m.built_at !== undefined && (typeof m.built_at !== 'string' || !Number.isFinite(Date.parse(m.built_at))))
    || (m.git !== undefined && typeof m.git !== 'string')) return false;
  const validLayer = layer => typeof layer?.zip === 'string' && layer.zip.trim() && isSize(layer.size) && isHash(layer.sha256);
  if (m.schema === 1) return m.layers === undefined && validLayer(m);
  return m.schema === 2 && m.zip === undefined && m.sha256 === undefined && m.size === undefined
    && validLayer(m.layers?.code)
    && (m.layers.deps === undefined || (validLayer(m.layers.deps) && isHash(m.layers.deps.lock_sha256)))
    && (m.layers.packs === undefined || (validLayer(m.layers.packs) && isHash(m.layers.packs.manifest_sha256) && Array.isArray(m.layers.packs.files)));
}

function resolveDownloadUrl(d) {
  if (d?.schema !== 1 || d.platform !== 'win32' || d.arch !== 'x64' || !['setup', 'portable'].includes(d.kind)
    || !isReleaseVersion(d.version) || !isSize(d.size) || !isHash(d.sha256) || !isPackageName(d.file)
    || typeof d.url !== 'string' || !d.url.trim() || /^(?:[?#]|\/\/)|[\\\x00-\x1f]/.test(d.url.trim())) return '';
  try {
    const url = new URL(d.url.trim().replace(/^\//, ''), `${UPDATE_BASE}/`);
    return ['https:', 'http:'].includes(url.protocol) && !url.pathname.endsWith('/') ? url.href : '';
  } catch (_) { return ''; }
}

async function fetchJson(url) {
  const sep = url.includes('?') ? '&' : '?';
  const bust = `${url}${sep}t=${Math.floor(Date.now() / 60000)}`;
  const res = await fetch(bust, { cache: 'no-store', signal: globalThis.AbortSignal?.timeout?.(12000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let toastTimer = null;
function showToast(message) {
  const el = $('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function copyToClipboard(text, successMsg) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg || '已复制到剪贴板');
    return true;
  } catch (_) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(successMsg || '已复制到剪贴板');
      return true;
    } catch (__) {
      showToast('浏览器限制剪贴板访问，请手动复制');
      return false;
    }
  }
}

// =========================================================================
// 1. OS 检测与跨平台提示
// =========================================================================
function detectClientPlatform() {
  const ua = navigator.userAgent || '';
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return 'mobile';
  if (/Mac/i.test(platform) || /Macintosh/i.test(ua)) return 'macos';
  if (/Linux/i.test(platform) && !/Android/i.test(ua)) return 'linux';
  if (/Win/i.test(platform) || /Windows/i.test(ua)) return 'windows';
  return 'unknown';
}

function applyOsHint() {
  const os = detectClientPlatform();
  const hint = $('os-hint');
  const copyLinkBtn = $('copy-link-btn');
  if (!hint) return;
  if (os === 'macos' || os === 'linux' || os === 'mobile') {
    const label = os === 'macos' ? 'macOS' : (os === 'linux' ? 'Linux' : '移动设备');
    hint.textContent = `当前设备为 ${label}。影坊 Studio 桌面端支持 Windows 10 / 11（64 位），可在首装包发布后复制直链到 Windows 电脑。`;
    hint.hidden = false;
    if (copyLinkBtn) copyLinkBtn.hidden = false;
  }
}

// =========================================================================
// 2. 交互式旗舰工作台预览（高保真非编导演工作台）
// =========================================================================
function renderWorkbenchStage(stageKey) {
  const body = $('app-stage-body');
  if (!body) return;
  document.querySelectorAll('.app-tab').forEach((btn) => {
    const active = btn.dataset.stage === stageKey;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  if (stageKey === 'bible') {
    body.innerHTML = `
      <div class="ws-split">
        <div class="ws-pane">
          <div class="ws-pane-head mono">
            <span class="text-teal">BIBLE · 故事脊梁与必留清单</span>
            <span class="badge-chip ok">结构校验通过</span>
          </div>
          <h4 class="ws-pane-title">第 1 集 · 雨夜不速之客</h4>
          <div class="causal-chain">
            <div class="scene-node">
              <span class="scene-code mono">SC-01</span>
              <span class="scene-text">暴雨夜自助洗车行，卷帘门留出半尺缝隙</span>
              <span class="scene-lock mono">开场定调</span>
            </div>
            <div class="scene-node">
              <span class="scene-code mono">SC-02</span>
              <span class="scene-text">陈默在后座缝隙拾获「浸湿牛皮信封」</span>
              <span class="scene-lock mono">必留线索</span>
            </div>
            <div class="scene-node climax">
              <span class="scene-code mono">SC-03</span>
              <span class="scene-text">门外黑伞停驻，霓虹映出陌生皮鞋轮廓</span>
              <span class="scene-lock mono">集尾钩子</span>
            </div>
          </div>
          <div class="ws-footer-bar mono">
            <span>因果链节点：6/6 闭合 · 必留台词 2/2 锁定</span>
            <span class="text-teal">单一真源已落库</span>
          </div>
        </div>

        <div class="ws-pane">
          <div class="ws-pane-head mono">
            <span class="text-tg">IDENTITY · 全剧身份裁决表</span>
            <span>跨章别名归并</span>
          </div>
          <h4 class="ws-pane-title">3 位角色 · 0 同名冲突</h4>
          <div class="alias-merge-box">
            <div class="alias-flow mono">
              <span class="alias-pill">老陈</span>
              <span class="alias-pill">洗车工</span>
              <span class="alias-pill">陈默</span>
              <span class="alias-arrow">→</span>
              <span class="badge-chip tg">CHAR-01</span>
            </div>
            <div class="entity-card">
              <div class="entity-avatar" aria-hidden="true">
                <svg width="28" height="28" viewBox="0 0 32 32" fill="none">
                  <circle cx="16" cy="11.5" r="5" stroke="#efebe5" stroke-width="1.5"/>
                  <path d="M6.5 27c1.6-4.8 5.2-7.5 9.5-7.5s7.9 2.7 9.5 7.5" stroke="#ff9f45" stroke-width="1.5" stroke-linecap="round"/>
                  <line x1="18.2" y1="10" x2="20.4" y2="11.2" stroke="#5fc6be" stroke-width="1.4" stroke-linecap="round"/>
                </svg>
              </div>
              <div class="entity-info">
                <strong>陈默 · 主角（洗车行夜班工）</strong>
                <span class="mono">音色已绑定：青年男低沉 · 语气克制</span>
              </div>
            </div>
            <div class="mini-roster mono">
              <div class="roster-chip"><span>CHAR-02 陌生黑伞客</span><span class="text-teal">待出场</span></div>
              <div class="roster-chip"><span>PROP-01 牛皮信封</span><span class="text-tg">已归属</span></div>
            </div>
          </div>
          <div class="ws-footer-bar mono">
            <span>下游剧本、资产与配音统一引用实体 ID</span>
            <span class="text-ok">ID 锁定</span>
          </div>
        </div>
      </div>
    `;
    return;
  }

  if (stageKey === 'assets') {
    body.innerHTML = `
      <div class="ws-split even">
        <div class="ws-pane">
          <div class="ws-pane-head mono">
            <span class="text-teal">CHAR-01 · 三视图定版 &amp; 雨湿变体</span>
            <span class="badge-chip ok">主图已锁定</span>
          </div>
          <h4 class="ws-pane-title">陈默 · 深灰防水围裙（雨湿状态变体）</h4>
          <div class="turnaround-plates mono">
            <div class="plate-slot locked">
              <svg class="plate-svg" viewBox="0 0 80 96" fill="none" aria-hidden="true">
                <line x1="8" y1="14" x2="72" y2="14" stroke="rgba(255,240,220,0.08)" stroke-dasharray="2 2"/>
                <line x1="8" y1="32" x2="72" y2="32" stroke="rgba(255,240,220,0.08)" stroke-dasharray="2 2"/>
                <line x1="8" y1="64" x2="72" y2="64" stroke="rgba(255,240,220,0.08)" stroke-dasharray="2 2"/>
                <line x1="40" y1="8" x2="40" y2="88" stroke="rgba(95,198,190,0.14)"/>
                <path d="M35 16c0-4 2.2-6 5-6s5 2 5 6c0 3.2-1.8 6-5 6s-5-2.8-5-6Z" fill="#232128" stroke="#5fc6be" stroke-width="1.2"/>
                <path d="M37 22v4l-11 4-2 22 4 1 2-15v26h20V38l2 15 4-1-2-22-11-4v-4" fill="#24222a" stroke="#efebe5" stroke-width="1.1" stroke-linejoin="round"/>
                <path d="M32 32h16l1 29H31l1-29Z" fill="rgba(95,198,190,0.14)" stroke="#5fc6be" stroke-width="1"/>
                <path d="M34 64l-1 22M46 64l1 22" stroke="#a59f96" stroke-width="2.5" stroke-linecap="round"/>
              </svg>
              <span class="plate-label">正面 · 定版</span>
            </div>
            <div class="plate-slot">
              <svg class="plate-svg" viewBox="0 0 80 96" fill="none" aria-hidden="true">
                <line x1="8" y1="14" x2="72" y2="14" stroke="rgba(255,240,220,0.08)" stroke-dasharray="2 2"/>
                <line x1="8" y1="32" x2="72" y2="32" stroke="rgba(255,240,220,0.08)" stroke-dasharray="2 2"/>
                <line x1="8" y1="64" x2="72" y2="64" stroke="rgba(255,240,220,0.08)" stroke-dasharray="2 2"/>
                <path d="M36 16c0-4 2.4-6 5.2-6 2.8 0 4.8 2 4.8 5.8 0 2.5-1 4.2-2.6 5.2l-1 1.4-4.4-.4c-1.3-1.2-2-3.3-2-6Z" fill="#232128" stroke="#a59f96" stroke-width="1.1"/>
                <path d="M37 23l-4 7-1 22 3 12h11l1-24-3-14-3-3h-4Z" fill="#222028" stroke="#a59f96" stroke-width="1.1" stroke-linejoin="round"/>
                <path d="M39 64l1 22M42 64l-2 22" stroke="#8e887f" stroke-width="2.4" stroke-linecap="round"/>
              </svg>
              <span class="plate-label">左侧视图</span>
            </div>
            <div class="plate-slot">
              <svg class="plate-svg" viewBox="0 0 80 96" fill="none" aria-hidden="true">
                <line x1="8" y1="14" x2="72" y2="14" stroke="rgba(255,240,220,0.08)" stroke-dasharray="2 2"/>
                <line x1="8" y1="32" x2="72" y2="32" stroke="rgba(255,240,220,0.08)" stroke-dasharray="2 2"/>
                <line x1="8" y1="64" x2="72" y2="64" stroke="rgba(255,240,220,0.08)" stroke-dasharray="2 2"/>
                <path d="M35 16c0-4 2.2-6 5-6s5 2 5 6c0 3.2-1.8 6-5 6s-5-2.8-5-6Z" fill="#1e1c22" stroke="#a59f96" stroke-width="1.1"/>
                <path d="M37 22v4l-11 4-2 22 4 1 2-15v26h20V38l2 15 4-1-2-22-11-4v-4" fill="#201e25" stroke="#a59f96" stroke-width="1.1" stroke-linejoin="round"/>
                <path d="M31 44h18" stroke="#ff9f45" stroke-width="1.2" stroke-dasharray="2 2"/>
                <path d="M34 64l-1 22M46 64l1 22" stroke="#8e887f" stroke-width="2.5" stroke-linecap="round"/>
              </svg>
              <span class="plate-label">背面视图</span>
            </div>
          </div>
          <div class="ws-footer-bar mono">
            <span class="palette-strip">
              <span>主色锁</span>
              <i class="swatch" style="background:#262930"></i>
              <i class="swatch" style="background:#56626a"></i>
              <i class="swatch" style="background:#c47a3f"></i>
            </span>
            <span class="text-teal">下游全镜唯一参考源</span>
          </div>
        </div>

        <div class="ws-pane">
          <div class="ws-pane-head mono">
            <span class="text-tg">SCENE-02 · 俯视平面光向与 180° 轴线</span>
            <span class="badge-chip tg">3 槽参考对齐</span>
          </div>
          <h4 class="ws-pane-title">老城自助洗车行 · 室内四墙平面锁</h4>
          <div class="floorplan-wrap">
            <svg class="floorplan-svg" viewBox="0 0 360 156" fill="none" aria-hidden="true">
              <rect x="26" y="14" width="308" height="128" rx="4" fill="#151418" stroke="rgba(255,240,220,0.22)" stroke-width="1.5"/>
              <line x1="26" y1="36" x2="26" y2="118" stroke="#ff9f45" stroke-width="3.5"/>
              <polygon points="28,38 148,18 148,136 28,116" fill="url(#neonSpill)"/>
              <rect x="148" y="34" width="110" height="8" rx="2" fill="rgba(95,198,190,0.32)" stroke="#5fc6be" stroke-width="1"/>
              <line x1="88" y1="84" x2="262" y2="84" stroke="rgba(255,240,220,0.25)" stroke-dasharray="4 4"/>
              <path d="M126 112 C160 124, 206 124, 236 108" stroke="#5fc6be" stroke-width="1.2" stroke-dasharray="3 3"/>
              <circle cx="192" cy="82" r="9" fill="#232128" stroke="#efebe5" stroke-width="1.5"/>
              <text x="192" y="103" text-anchor="middle" fill="#efebe5" font-size="9" font-family="monospace">CHAR-01</text>
              <circle cx="96" cy="82" r="6" fill="rgba(255,159,69,0.2)" stroke="#ff9f45" stroke-width="1.2"/>
              <text x="96" y="69" text-anchor="middle" fill="#ff9f45" font-size="9" font-family="monospace">黑伞 · 门外</text>
              <polygon points="140,130 151,124 151,136" fill="#5fc6be"/>
              <text x="158" y="133" fill="#5fc6be" font-size="9" font-family="monospace">CAM-A 正打</text>
              <polygon points="244,50 232,43 232,57" fill="#ff9f45"/>
              <text x="252" y="53" fill="#ff9f45" font-size="9" font-family="monospace">CAM-B 反打</text>
              <text x="36" y="28" fill="#ff9f45" font-size="9" font-family="monospace">左暖光 3200K</text>
              <text x="266" y="28" fill="#5fc6be" font-size="9" font-family="monospace">顶冷光 5600K</text>
              <defs>
                <linearGradient id="neonSpill" x1="28" y1="78" x2="148" y2="78" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#ff9f45" stop-opacity="0.22"/>
                  <stop offset="1" stop-color="#ff9f45" stop-opacity="0"/>
                </linearGradient>
              </defs>
            </svg>
          </div>
          <div class="ws-footer-bar mono">
            <span>道具归属：牛皮信封 / 黑伞 / 卷帘门</span>
            <span class="text-ok">0 穿帮告警</span>
          </div>
        </div>
      </div>
    `;
    return;
  }

  if (stageKey === 'shotlist') {
    const activeSeed = state.demoSeeds[state.demoActiveSeedIdx] || state.demoSeed;
    const warmShift = (activeSeed % 3 === 0) ? '#ff9f45' : (activeSeed % 3 === 1 ? '#f28b50' : '#ffb86c');
    const rimShift = (activeSeed % 2 === 0) ? '#5fc6be' : '#73d2c9';
    const verBtns = state.demoSeeds.map((sd, idx) => `
      <button type="button" class="ver-btn mono${idx === state.demoActiveSeedIdx ? ' active' : ''}" data-seed-idx="${idx}">v${idx + 1}</button>
    `).join('');

    body.innerHTML = `
      <div class="monitor-layout">
        <div class="cinema-frame">
          <div class="cinema-viewport">
            <svg viewBox="0 0 480 270" fill="none" aria-hidden="true">
              <rect width="480" height="270" fill="#0b0c10"/>
              <!-- 洗车房建筑纵深与卷帘门半开缝隙 -->
              <rect x="0" y="0" width="168" height="122" fill="#131419"/>
              <g stroke="rgba(255,240,220,0.08)" stroke-width="1">
                <line x1="0" y1="22" x2="168" y2="22"/><line x1="0" y1="42" x2="168" y2="42"/>
                <line x1="0" y1="62" x2="168" y2="62"/><line x1="0" y1="82" x2="168" y2="82"/>
                <line x1="0" y1="102" x2="168" y2="102"/>
              </g>
              <rect x="0" y="120" width="168" height="4" fill="#2b2830"/>
              <!-- 门缝外雨夜街灯暖橙光束切入室内 -->
              <polygon points="0,124 168,124 270,270 0,270" fill="url(#rainGlow)"/>
              <polygon points="12,124 156,124 218,270 0,270" fill="url(#rainCore)"/>
              <!-- 门外黑色雨伞轮廓 -->
              <path d="M36 178 C52 154, 108 154, 124 178 Z" fill="#0d0d11" stroke="${warmShift}" stroke-opacity="0.45" stroke-width="1"/>
              <line x1="80" y1="178" x2="80" y2="218" stroke="#1d1c22" stroke-width="2"/>
              <!-- 室内冷白日光灯管与右侧建筑立柱 -->
              <rect x="234" y="20" width="154" height="4" rx="2" fill="${rimShift}" opacity="0.78"/>
              <ellipse cx="310" cy="48" rx="135" ry="38" fill="${rimShift}" opacity="0.08"/>
              <rect x="424" y="0" width="56" height="270" fill="#111015"/>
              <!-- 车厢后排剪影与积水反光 -->
              <path d="M180 270 L204 214 L430 202 L480 270 Z" fill="#121116" stroke="rgba(255,240,220,0.08)" stroke-width="1"/>
              <ellipse cx="122" cy="248" rx="115" ry="15" fill="${warmShift}" opacity="0.16"/>
              <ellipse cx="330" cy="244" rx="105" ry="14" fill="${rimShift}" opacity="0.1"/>
              <!-- 陈默写实电影侧身剪影（俯身回头望向门缝） -->
              <path d="M234 270 L248 188 C253 166 272 152 296 150 L316 152 C340 156 358 172 368 198 L382 270 Z" fill="#16151b" stroke="${rimShift}" stroke-opacity="0.52" stroke-width="1.2"/>
              <path d="M276 151 C272 140 271 124 278 113 C284 103 297 100 308 104 C319 108 323 120 321 133 C319 143 313 149 306 152 Z" fill="#18171e" stroke="${warmShift}" stroke-opacity="0.58" stroke-width="1.2"/>
              <!-- 侧脸边缘暖光轮廓与围裙反光边 -->
              <path d="M279 113 C274 123 274 137 278 148" stroke="${warmShift}" stroke-width="1.6" stroke-linecap="round"/>
              <path d="M250 192 C258 174 272 162 288 158" stroke="${warmShift}" stroke-opacity="0.55" stroke-width="1.2" stroke-linecap="round"/>
              <!-- 浸湿牛皮信封焦点（带折角与暖光高光） -->
              <g transform="rotate(-9 204 206)">
                <rect x="200" y="198" width="54" height="34" rx="2" fill="#523b26" stroke="${warmShift}" stroke-width="1.4"/>
                <path d="M201 199 L227 217 L253 199" stroke="${warmShift}" stroke-opacity="0.65" stroke-width="1"/>
              </g>
              <!-- 细雨斜纹 -->
              <g stroke="rgba(239,235,229,0.22)" stroke-width="0.9">
                <line x1="28" y1="134" x2="18" y2="174"/><line x1="62" y1="142" x2="52" y2="184"/>
                <line x1="104" y1="130" x2="94" y2="170"/><line x1="142" y1="146" x2="132" y2="186"/>
                <line x1="48" y1="192" x2="38" y2="232"/><line x1="118" y1="186" x2="108" y2="226"/>
                <line x1="164" y1="168" x2="154" y2="208"/>
              </g>
              <!-- 电影三分线与取景角标 -->
              <g stroke="rgba(255,240,220,0.075)" stroke-width="0.8">
                <line x1="160" y1="0" x2="160" y2="270"/><line x1="320" y1="0" x2="320" y2="270"/>
                <line x1="0" y1="90" x2="480" y2="90"/><line x1="0" y1="180" x2="480" y2="180"/>
              </g>
              <g stroke="rgba(255,159,69,0.58)" stroke-width="1.2">
                <path d="M20 34 V20 H34"/><path d="M446 20 H460 V34"/>
                <path d="M20 236 V250 H34"/><path d="M446 250 H460 V236"/>
              </g>
              <defs>
                <linearGradient id="rainGlow" x1="0" y1="180" x2="255" y2="210" gradientUnits="userSpaceOnUse">
                  <stop stop-color="${warmShift}" stop-opacity="0.28"/>
                  <stop offset="0.6" stop-color="${warmShift}" stop-opacity="0.09"/>
                  <stop offset="1" stop-color="${warmShift}" stop-opacity="0"/>
                </linearGradient>
                <linearGradient id="rainCore" x1="0" y1="140" x2="195" y2="245" gradientUnits="userSpaceOnUse">
                  <stop stop-color="#ffd199" stop-opacity="0.16"/>
                  <stop offset="1" stop-color="${warmShift}" stop-opacity="0"/>
                </linearGradient>
              </defs>
            </svg>
            <div class="hud-top mono">
              <span class="hud-pill tg">SHOT 04 · MCU · 35mm</span>
              <span class="hud-pill ok">VQA 96/100 PASS</span>
            </div>
            <div class="hud-bottom mono">
              <span class="hud-pill">seed ${activeSeed}</span>
              <span class="hud-pill">缓推 3.6s · 24fps</span>
            </div>
          </div>
          <div class="frame-caption-bar mono">
            <div class="seed-history">
              <span class="dim" style="font-size:11px;margin-right:4px;">抽卡历史</span>
              ${verBtns}
            </div>
            <button type="button" class="demo-btn" id="demo-reroll-btn">换种子直连重抽 ↻</button>
          </div>
        </div>

        <div class="shot-list">
          <div class="shot-row active-shot">
            <div>
              <div class="shot-row-meta mono">SHOT 04 · 中近景 MCU · 缓推 3.6s · seed ${activeSeed}</div>
              <div class="shot-row-text">陈默俯身拾起车座下浸湿的牛皮信封，警觉抬头望向半开的卷帘门缝</div>
            </div>
            <span class="badge-chip ok mono">VQA 过检</span>
          </div>
          <div class="shot-row">
            <div>
              <div class="shot-row-meta mono">SHOT 05 · 过肩反打 OTS · 固定 4.2s · 180° 光向换边</div>
              <div class="shot-row-text">卷帘门外黑色雨伞缓缓抬起，雨水沿伞骨滑落积水映出霓虹反光</div>
            </div>
            <span class="badge-chip teal mono">首帧已锁定</span>
          </div>
          <div class="ws-pane" style="padding:12px 14px;gap:6px;">
            <div class="ws-pane-head mono">
              <span class="text-teal">单条精准返工机制</span>
              <span>零连坐锁态</span>
            </div>
            <p class="ws-pane-desc">单条设定图、首帧或视频可随时换随机种子直连重抽，所有历史版本保留在轨随时回切，已过检镜头默认锁定不覆写。</p>
          </div>
        </div>
      </div>
    `;

    const rerollBtn = $('demo-reroll-btn');
    if (rerollBtn) {
      rerollBtn.addEventListener('click', () => {
        const nextSeed = Math.floor(100000 + Math.random() * 899999);
        state.demoSeed = nextSeed;
        if (state.demoSeeds.length >= 4) state.demoSeeds.shift();
        state.demoSeeds.push(nextSeed);
        state.demoActiveSeedIdx = state.demoSeeds.length - 1;
        renderWorkbenchStage('shotlist');
        showToast(`演示：已换新随机种子 ${nextSeed} 重抽，旧版本已归档留史`);
      });
    }
    body.querySelectorAll('.ver-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.seedIdx);
        if (Number.isInteger(idx) && state.demoSeeds[idx]) {
          state.demoActiveSeedIdx = idx;
          state.demoSeed = state.demoSeeds[idx];
          renderWorkbenchStage('shotlist');
        }
      });
    });
    return;
  }

  if (stageKey === 'agent') {
    const statusText = state.demoAgentStatus === 'approved'
      ? '演示态：已授权进入执行队列'
      : (state.demoAgentStatus === 'cancelled' ? '演示态：已取消，零费用消耗' : '状态：等待确认');
    const badgeLabel = state.demoAgentStatus === 'approved'
      ? '付费操作确认卡 · 已授权'
      : (state.demoAgentStatus === 'cancelled' ? '付费操作确认卡 · 已取消' : '付费操作确认卡 · 待授权');
    const badgeCls = state.demoAgentStatus === 'approved' ? 'ok' : (state.demoAgentStatus === 'cancelled' ? 'teal' : 'tg');

    body.innerHTML = `
      <div class="ws-split">
        <div class="ws-pane">
          <div class="ws-pane-head mono">
            <span class="text-teal">PRODUCER AGENT · 唯一制片助理</span>
            <span>干跑预检完成</span>
          </div>
          <div class="agent-chat-log">
            <div class="chat-bubble user">把《雨夜洗车行》第 1 集全部 14 个镜头生成视频，优先稳角色连贯，先报费用再执行。</div>
            <div class="chat-bubble agent">
              已完成只读预检（未开机）：第 1 集 14/14 镜首帧均已过检并锁定参考槽，建议走云 GPU 5090 MiniMax H3 批量执行，完成后自动安全关机。
              <div class="check-pills mono">
                <span>14/14 首帧就绪</span>
                <span>预检 0 开机</span>
                <span>plan_hash: 8f3a1c</span>
              </div>
            </div>
          </div>
          <div class="ws-footer-bar mono">
            <span>防漂移校验通过 · 等待人工拍板</span>
            <span class="text-teal">可随时取消</span>
          </div>
        </div>

        <div class="ws-pane accent-tg">
          <div class="ws-pane-head mono">
            <span class="badge-chip ${badgeCls}">${badgeLabel}</span>
            <span>干跑锚点 8f3a1c</span>
          </div>
          <h4 class="ws-pane-title">批量生成第 1 集 · 14 镜视频</h4>
          <p class="ws-pane-desc">仅在你点击「确认授权执行」后才会拉起算力或调用付费接口；异常重启对在途任务只恢复轮询，绝不重复下单。</p>
          <div class="gate-kv-grid">
            <div class="kv-box">
              <span class="label">默认视频路线</span>
              <strong class="mono">云 GPU 5090 · H3</strong>
            </div>
            <div class="kv-box">
              <span class="label">预估耗时与算力费</span>
              <strong class="mono text-tg">约 11 分钟 · ￥2.40</strong>
            </div>
          </div>
          <div class="ws-footer-bar">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="demo-btn primary" id="demo-approve-btn">确认授权执行</button>
              <button type="button" class="demo-btn" id="demo-cancel-btn">暂不执行（保持关机）</button>
            </div>
            <span id="demo-confirm-state" class="mono">${statusText}</span>
          </div>
        </div>
      </div>
    `;
    const approveBtn = $('demo-approve-btn');
    const cancelBtn = $('demo-cancel-btn');
    const gpuStatus = $('demo-gpu-status');
    const gpuLed = $('demo-gpu-led');
    if (approveBtn) {
      approveBtn.addEventListener('click', () => {
        state.demoAgentStatus = 'approved';
        if (gpuStatus) gpuStatus.textContent = '云 GPU 门卫：按需开机运行中（空闲将自动关机）';
        if (gpuLed) gpuLed.classList.add('running');
        renderWorkbenchStage('agent');
        showToast('演示：确认后才触发开机与生成，绝不静默扣费');
      });
    }
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        state.demoAgentStatus = 'cancelled';
        if (gpuStatus) gpuStatus.textContent = '云 GPU 门卫：待机已关机 (￥0.00/h)';
        if (gpuLed) gpuLed.classList.remove('running');
        renderWorkbenchStage('agent');
        showToast('演示：已取消操作，云 GPU 维持关机状态');
      });
    }
    return;
  }

  // post
  body.innerHTML = `
    <div class="nle-shell">
      <div class="nle-timeline">
        <div class="ws-pane-head mono">
          <span class="text-teal">NLE TIMELINE · 多轨混音与成片交付</span>
          <span class="badge-chip ok">H.264 成片已就绪</span>
        </div>
        <div class="nle-tracks-wrap">
          <div class="time-ruler mono">
            <span>00:00</span><span>00:15</span><span>00:30</span><span>00:45</span><span>01:00</span>
          </div>
          <div class="playhead-line" aria-hidden="true"></div>
          <div class="track-stack mono">
            <div class="track-row">
              <span class="track-label">V1 画面</span>
              <div class="track-lane">
                <div class="clip-seg v-clip" style="flex:1.1"><span>S01–S03</span></div>
                <div class="clip-seg v-clip active" style="flex:1.6"><span>S04 雨夜拾信封 · 3.6s</span><span>24fps</span></div>
                <div class="clip-seg v-clip" style="flex:1.4"><span>S05–S10</span></div>
                <div class="clip-seg v-clip" style="flex:0.9"><span>S11–S14</span></div>
              </div>
            </div>
            <div class="track-row">
              <span class="track-label">A1 对白</span>
              <div class="track-lane">
                <div class="clip-seg a1-clip" style="flex:1.8">
                  <span>LLM 配音导演 · 克制压低</span>
                  <span class="wave-bars" aria-hidden="true">
                    <i style="height:10px;animation-delay:0s"></i><i style="height:15px;animation-delay:0.15s"></i>
                    <i style="height:8px;animation-delay:0.3s"></i><i style="height:14px;animation-delay:0.45s"></i>
                    <i style="height:11px;animation-delay:0.6s"></i>
                  </span>
                </div>
                <div class="clip-seg a1-clip" style="flex:1.2">
                  <span>句界双拍衔接</span>
                  <span class="wave-bars" aria-hidden="true">
                    <i style="height:9px;animation-delay:0.2s"></i><i style="height:13px;animation-delay:0.4s"></i>
                    <i style="height:7px;animation-delay:0.55s"></i>
                  </span>
                </div>
              </div>
            </div>
            <div class="track-row">
              <span class="track-label">A2 音景</span>
              <div class="track-lane">
                <div class="clip-seg a2-clip">
                  <span>自定义 BGM 曲库压限 + 300ms Room Tone 换场平滑</span>
                  <span>-16.5 LUFS</span>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="ws-footer-bar mono">
          <span>22/22 切点跳变 ≤ 3.5 dB · 字幕安全区对齐</span>
          <span class="text-teal">1920×1080 · H.264 MP4</span>
        </div>
      </div>

      <div class="lufs-meter-card mono">
        <div class="ws-pane-head">
          <span>MASTER SCOPE</span>
          <span class="text-ok">PASS</span>
        </div>
        <div>
          <div class="dim" style="font-size:11px;margin-bottom:3px;">广电响度目标</div>
          <div class="lufs-big">-16.5 <span style="font-size:12px;color:var(--ink-3);">LUFS</span></div>
        </div>
        <div class="meter-bars">
          <div class="meter-bar-row"><span>L</span><div class="meter-track"><div class="meter-fill" style="width:76%"></div></div><span>-1.4</span></div>
          <div class="meter-bar-row"><span>R</span><div class="meter-track"><div class="meter-fill" style="width:72%"></div></div><span>-1.6</span></div>
        </div>
        <div class="ws-footer-bar" style="padding-top:8px;">
          <span>60.4s 成片落盘</span>
          <span class="text-tg">本机可播</span>
        </div>
      </div>
    </div>
  `;
}

// =========================================================================
// 3. 交互式 9 步制片管线
// =========================================================================
const PIPELINE_DATA = [
  { num: '01', name: '原文拆章', sub: '结构化导入', desc: '导入长篇小说或单章文本，按章管理原文，完整保留段落与关键叙事要素。', tags: ['本地项目库', '段落真源'] },
  { num: '02', name: '故事圣经', sub: '因果脊梁', desc: '提炼全剧世界观、冲突主线、阶段目标与必留清单，让后续集数不跑偏。', tags: ['必留清单', '跨集连贯'] },
  { num: '03', name: '身份裁决', sub: '实体去重', desc: '自动归并同一角色的不同称谓与别称，确保全剧角色、场景与道具 ID 唯一。', tags: ['别名归并', '唯一 ID'] },
  { num: '04', name: '剧本改编', sub: '分场对白', desc: '将原文改编为标准影视分场剧本，明确区分镜头动作、角色对白、画外音与内心独白。', tags: ['10 类剧本行', '自然分集'] },
  { num: '05', name: '资产设定卡', sub: '三视图定版', desc: '生成角色三视图、场景主图、道具设定及换装/暗场变体，形成视觉单一真源。', tags: ['三视图锁定', '状态变体'] },
  { num: '06', name: '逐镜镜表', sub: '机位与连戏', desc: '编排每镜景别、运镜、对白时长、首帧参考槽与 180° 光向轴线规则。', tags: ['180° 轴线', '反打光向'] },
  { num: '07', name: '首帧与视频', sub: 'QA 自愈抽卡', desc: '并行生成高清首帧与动态视频，结合 VLM 视觉质检自动诊断重抽，也支持单条换种子直抽。', tags: ['VLM 识图 QA', '多机并发'] },
  { num: '08', name: '配音与混音', sub: '配音导演', desc: '调用全局音色库与整场 LLM 配音导演控制情绪停顿，混入环境底噪与用户曲库 BGM。', tags: ['全局音色库', '-16.5 LUFS'] },
  { num: '09', name: '成片交付', sub: 'H.264 成品', desc: '自动对齐声画与字幕、光流补顺并转码标准 H.264 MP4，支持浏览器回看与一键定位本地文件。', tags: ['H.264 直播', '本地交付'] },
];

function initPipeline() {
  const rail = $('pipeline-steps');
  const detail = $('pipeline-detail');
  if (!rail || !detail) return;

  rail.innerHTML = PIPELINE_DATA.map((step, idx) => `
    <button type="button" class="pipe-step${idx === 0 ? ' active' : ''}" role="tab" aria-selected="${idx === 0}" data-pipe="${idx}">
      <span class="pipe-num mono">${step.num}</span>
      <span class="pipe-name">${step.name}</span>
      <span class="pipe-sub">${step.sub}</span>
    </button>
  `).join('');

  function selectStep(index) {
    const item = PIPELINE_DATA[index] || PIPELINE_DATA[0];
    rail.querySelectorAll('.pipe-step').forEach((btn, i) => {
      const active = i === index;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    detail.innerHTML = `
      <div class="pipeline-detail-main">
        <h3><span class="mono text-tg" style="margin-right:8px;">STEP ${item.num}</span>${item.name}</h3>
        <p>${item.desc}</p>
      </div>
      <div class="pipeline-detail-tags mono">
        ${item.tags.map((t) => `<span>${t}</span>`).join('')}
      </div>
    `;
  }

  rail.addEventListener('click', (e) => {
    const btn = e.target.closest('.pipe-step');
    if (!btn) return;
    selectStep(Number(btn.dataset.pipe) || 0);
  });

  selectStep(0);
}

// =========================================================================
// 4. 三条算力与模型生态路线
// =========================================================================
const ROUTE_DATA = {
  api: {
    badge: '轻薄本首选 · 无需独立显卡',
    badgeClass: 'tg',
    title: '全云端 API 弹性混搭路线',
    desc: '零硬件门槛，填入你自己的模型 API 或中转站密钥即可开工。主面板支持一键免费同步账号可用模型，并随时手填新发布的模型 ID，无需等待软件发版。',
    items: [
      { k: '文本编剧与制片助理', v: '支持 DeepSeek / Gemini / OpenAI 兼容协议，支持思考模型与快模型分层路由。' },
      { k: '角色与首帧生图', v: '内置 Gemini（含 Nano Banana 3，支持多图参考）、OpenAI、Seedream 等，支持动态发现模型与通用 1K/2K/4K 档位。' },
      { k: '视频生成接口', v: '接入 MiniMax 官方/中转视频接口与自定义中转可灵 Kling 协议，自由填写模型 ID。' },
      { k: '角色语音合成', v: '支持 MiniMax Speech、豆包预置音色与复刻音色，收口至全局音色库跨剧复用。' },
    ],
    tip: '提示：各环节完全解耦，你可以只用 API 做编剧与配音，生图与视频按预算随时切云 GPU 或本机显卡。',
  },
  cloud: {
    badge: '高频量产性价比 · 按需秒启',
    badgeClass: 'teal',
    title: '云 GPU 金镜像 + 开源底座路线',
    desc: '针对高频批量产片团队。依托经完整冷启验收的社区金镜像按需一键拉起云端 RTX 5090，配合多机并发大幅降低单集画面成本，跑完自动关机止损。',
    items: [
      { k: '云端生图底座', v: 'Qwen-Image 2.1 Base / Turbo，支持 3 槽参考图锁定与多机并行出首帧。' },
      { k: '云端视频底座', v: 'MiniMax H3（G0 / G2 及首尾帧 FL2VA / 锁声变体），按镜自动路由最优参考策略。' },
      { k: '计费门卫与断电恢复', v: '预检绝不开机、空闲自动关机；重启后有云端任务号只恢复轮询，杜绝重复下单。' },
      { k: '金镜像标准维护', v: '镜像清单统一版本校验，缺件直接原子重建，告别手工 SSH 折腾环境依赖。' },
    ],
    tip: '提示：首次配置好算力平台凭证后，所有开停机均受制片助理确认卡与空闲门卫保护。',
  },
  local: {
    badge: '零生图边际费 · 资产离线',
    badgeClass: 'ok',
    title: '本机 NVIDIA 显卡独立托管路线',
    desc: '适合配备 RTX 12 GB+ 显卡的创作者。影坊在隔离目录内独立托管本地生图运行时，反复抽卡调整角色三视图与场景首帧零 API 费用。',
    items: [
      { k: '独立托管运行时', v: '内置运行时清单，支持应用内一键安装、异常自检修复与复用，不污染系统环境。' },
      { k: '离线隐私保障', v: '未上线商业短剧的角色造型与分镜初稿全部在本机显卡完成，原图不出本地硬盘。' },
      { k: '混搭无缝切换', v: '本机免费定版角色与首帧，进入视频段后再一键切换云 GPU 或官方视频 API。' },
      { k: '长批次稳定守护', v: '自动管理生图队列与显存回收，适合多集连续批量抽卡。' },
    ],
    tip: '提示：本地生图为可选能力；若暂不开启，安装体积与普通办公桌面软件相仿。',
  },
};

function renderRoute(key) {
  const panel = $('route-panel');
  if (!panel) return;
  const r = ROUTE_DATA[key] || ROUTE_DATA.api;
  document.querySelectorAll('.route-tab').forEach((btn) => {
    const active = btn.dataset.route === key;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  panel.innerHTML = `
    <div class="route-summary-col">
      <div><span class="badge-chip ${r.badgeClass} mono">${r.badge}</span></div>
      <h3>${r.title}</h3>
      <p>${r.desc}</p>
      <div class="route-tip">${r.tip}</div>
    </div>
    <div class="route-items-grid">
      ${r.items.map((it) => `
        <div class="route-item">
          <div class="route-item-k mono">${it.k}</div>
          <div class="route-item-v">${it.v}</div>
        </div>
      `).join('')}
    </div>
  `;
}

// =========================================================================
// 5. 结构化解析更新日志 & 历史版本时间线
// =========================================================================
function renderStructuredNotes(rawNotes, fallbackVersion) {
  const el = $('release-notes');
  if (!el) return;
  const text = String(rawNotes || '').trim();
  if (!text) {
    el.textContent = `${fallbackVersion} 暂无更新说明。`;
    return;
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (!lines.length) {
    el.textContent = text;
    return;
  }

  el.innerHTML = lines.map((line) => {
    const cleaned = line
      .replace(/^\d+[\.、\)]\s*/, '')
      .replace(/^[-*•]\s*/, '')
      .replace(/[;；]\s*$/, '');
    let badgeText = '优化';
    let badgeCls = 'opt';
    if (/新增|支持|上线|引入|打通/.test(cleaned)) {
      badgeText = '新增';
      badgeCls = 'feat';
    } else if (/修复|解除|清零|根治|解决|补齐|避免/.test(cleaned)) {
      badgeText = '修复';
      badgeCls = 'fix';
    }
    return `
      <div class="note-item">
        <span class="note-badge ${badgeCls} mono">${badgeText}</span>
        <span>${escapeHtml(cleaned)}</span>
      </div>
    `;
  }).join('');
}

function renderVersionHistory(liveManifest, liveDownload) {
  const list = $('history-list');
  if (!list) return;
  const items = BUILTIN_MILESTONES.map((m) => ({ ...m }));

  if (liveManifest && liveManifest.version) {
    const exists = items.find((x) => x.version === liveManifest.version);
    const liveDate = liveManifest.built_at ? formatDate(liveManifest.built_at).slice(0, 10) : '最新';
    const firstLine = String(liveManifest.notes || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '最新在线热更发布。';
    if (exists) {
      exists.date = liveDate;
      exists.tag = '当前在线';
    } else {
      items.unshift({
        version: liveManifest.version,
        date: liveDate,
        tag: '当前在线',
        summary: firstLine.replace(/^\d+[\.、\)]\s*/, ''),
      });
    }
  }

  if (liveDownload && liveDownload.version) {
    const inst = items.find((x) => x.version === liveDownload.version);
    if (inst) inst.tag = inst.tag === '当前在线' ? '当前在线 · 当前首装包' : '当前首装包';
    else {
      items.push({ version: liveDownload.version, date: formatDate(liveDownload.updated_at).slice(0, 10),
        tag: '当前首装包', summary: `Windows x64 · ${formatBytes(liveDownload.size)}` });
    }
    items.sort((a, b) => compareSemver(b.version, a.version));
  }

  list.innerHTML = items.map((m) => `
    <div class="history-item">
      <div class="history-item-head mono">
        <strong>v${escapeHtml(m.version)} · ${escapeHtml(m.tag)}</strong>
        <span>${escapeHtml(m.date)}</span>
      </div>
      <div>${escapeHtml(m.summary)}</div>
    </div>
  `).join('');
}

// =========================================================================
// 6. SHA-256 校验工坊（复制哈希 + PowerShell 命令 + 浏览器离线验真）
// =========================================================================
function updateChecksumView() {
  const d = state.download;
  const zip = !!d && /\.zip$/i.test(d.file);
  const exe = !!d && (!zip || (isHash(d.exe_sha256) && isPackageName(d.exe_name) && /\.exe$/i.test(d.exe_name)));
  if (!zip || !exe) state.hashTarget = zip ? 'zip' : 'exe';
  $('checksum-row').hidden = !d;
  $('copy-sha-btn').disabled = !d;
  $('copy-ps-btn').disabled = !d;
  $('switch-zip-hash').hidden = !zip;
  $('switch-exe-hash').hidden = !exe;
  $('meta-sha256').textContent = getActiveChecksumInfo().hash || '—';
  document.querySelectorAll('.mini-switch').forEach((btn) => {
    btn.classList.toggle('active', !!d && btn.dataset.hashTarget === state.hashTarget);
  });
}

function getActiveChecksumInfo() {
  const d = state.download;
  if (!d) return { hash: '', file: '' };
  if (state.hashTarget === 'exe' && /\.zip$/i.test(d.file)) return { hash: d.exe_sha256, file: d.exe_name };
  return { hash: d.sha256, file: d.file };
}

function copyChecksumCommand() {
  const { file } = getActiveChecksumInfo();
  if (!file) return;
  const literal = file.replace(/'/g, "''");
  copyToClipboard(`Get-FileHash -LiteralPath '.\\${literal}' -Algorithm SHA256`, '已复制 PowerShell 校验命令');
}

async function verifyLocalFile(file) {
  const resEl = $('verify-result');
  const d = state.download;
  if (!file || !resEl || !d) return;
  if (!window.crypto || !window.crypto.subtle) {
    resEl.className = 'verify-result fail mono';
    resEl.textContent = '当前浏览环境不支持 Web Crypto，请使用上方 PowerShell 命令校验。';
    return;
  }
  if (file.size > 1024 * 1024 * 1024) {
    resEl.className = 'verify-result fail mono';
    resEl.textContent = '文件超过 1 GB，建议使用 PowerShell Get-FileHash 校验。';
    return;
  }

  resEl.className = 'verify-result busy mono';
  resEl.textContent = `正在本地计算 ${file.name} (${formatBytes(file.size)}) 的 SHA-256…`;
  try {
    const buf = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest('SHA-256', buf);
    const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    if (d !== state.download) return;
    const matchZip = /\.zip$/i.test(d.file) && hex === d.sha256.toLowerCase();
    const exeHash = /\.exe$/i.test(d.file) ? d.sha256 : d.exe_sha256;
    const matchExe = isHash(exeHash) && hex === exeHash.toLowerCase();

    if (matchZip || matchExe) {
      resEl.className = 'verify-result ok mono';
      resEl.textContent = `✓ 校验一致（${matchZip ? '.zip 封装包' : '.exe 程序'}，SHA-256 前 12 位为 ${hex.slice(0, 12)}）`;
      showToast('文件的 SHA-256 与首装清单一致');
    } else {
      resEl.className = 'verify-result fail mono';
      resEl.textContent = `✗ 哈希不匹配（计算值前 12 位：${hex.slice(0, 12)}…），请确认是否下载完整或为最新首装包。`;
    }
  } catch (err) {
    if (d !== state.download) return;
    resEl.className = 'verify-result fail mono';
    resEl.textContent = `本地计算失败（${err.message || '内存受限'}），请改用 PowerShell 校验命令。`;
  }
}

function wireChecksumLab() {
  const copyShaBtn = $('copy-sha-btn');
  const copyPsBtn = $('copy-ps-btn');
  const dropzone = $('verify-dropzone');
  const fileInput = $('verify-file-input');

  document.querySelectorAll('.mini-switch').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.hashTarget = btn.dataset.hashTarget || 'zip';
      updateChecksumView();
    });
  });

  if (copyShaBtn) {
    copyShaBtn.addEventListener('click', () => {
      const { hash } = getActiveChecksumInfo();
      copyToClipboard(hash, '已复制 SHA-256 校验码');
    });
  }

  if (copyPsBtn) copyPsBtn.addEventListener('click', copyChecksumCommand);

  if (dropzone && fileInput) {
    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener('change', () => {
      if (fileInput.files && fileInput.files[0]) verifyLocalFile(fileInput.files[0]);
      fileInput.value = '';
    });
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        verifyLocalFile(e.dataTransfer.files[0]);
      }
    });
  }
}

// =========================================================================
// 7. 导航联动、移动端抽屉、FAQ、滚动显现与 Ctrl+K 速查面板
// =========================================================================
function wireUiInteractions() {
  // 工作台 5 Tab
  document.querySelectorAll('.app-tab').forEach((btn) => {
    btn.addEventListener('click', () => renderWorkbenchStage(btn.dataset.stage));
  });

  // 三路线切换
  document.querySelectorAll('.route-tab').forEach((btn) => {
    btn.addEventListener('click', () => renderRoute(btn.dataset.route));
  });

  // 历史版本折叠
  const histBtn = $('history-toggle');
  const histList = $('history-list');
  const histCh = $('history-chevron');
  if (histBtn && histList) {
    histBtn.addEventListener('click', () => {
      const willOpen = histList.hidden;
      histList.hidden = !willOpen;
      histBtn.setAttribute('aria-expanded', String(willOpen));
      if (histCh) histCh.textContent = willOpen ? '收起 ▴' : '展开 ▾';
    });
  }

  // FAQ 手风琴
  document.querySelectorAll('.faq-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = btn.closest('.faq-item');
      const isOpen = item.classList.toggle('open');
      btn.setAttribute('aria-expanded', String(isOpen));
    });
  });

  // 移动端抽屉
  const menuBtn = $('mobile-menu-btn');
  const drawer = $('mobile-drawer');
  if (menuBtn && drawer) {
    const closeDrawer = () => {
      drawer.hidden = true;
      menuBtn.setAttribute('aria-expanded', 'false');
    };
    menuBtn.addEventListener('click', () => {
      const next = drawer.hidden;
      drawer.hidden = !next;
      menuBtn.setAttribute('aria-expanded', String(next));
    });
    drawer.querySelectorAll('a').forEach((a) => a.addEventListener('click', closeDrawer));
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  }

  // 复制安装包直链
  const copyLinkBtn = $('copy-link-btn');
  if (copyLinkBtn) {
    copyLinkBtn.addEventListener('click', () => {
      if (!state.downloadHref) {
        showToast('安装包链接尚未同步完成');
        return;
      }
      copyToClipboard(state.downloadHref, '已复制 Windows 安装包直链');
    });
  }

  // Scroll Reveal（零漏显：首屏/已过视口立即显影，滚动与 hash 跳转兜底全部可见）
  const revealEls = Array.from(document.querySelectorAll('.reveal'));
  if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.documentElement.classList.add('js-reveal');
    const revealVisibleInView = () => {
      const vh = window.innerHeight || 900;
      revealEls.forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.top < vh + 140) el.classList.add('visible');
      });
    };
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('visible');
          io.unobserve(entry.target);
        }
      });
    }, { threshold: 0, rootMargin: '140px 0px 140px 0px' });
    revealEls.forEach((el) => io.observe(el));
    revealVisibleInView();
    window.addEventListener('scroll', revealVisibleInView, { passive: true });
    window.addEventListener('hashchange', () => setTimeout(revealVisibleInView, 60));
  } else {
    revealEls.forEach((el) => el.classList.add('visible'));
  }

  // Scrollspy 顶部导航高亮
  const navLinks = Array.from(document.querySelectorAll('.nav-links a[data-nav]'));
  const targets = navLinks.map((a) => ({ a, el: $(a.dataset.nav) })).filter((x) => x.el);
  if ('IntersectionObserver' in window && targets.length) {
    const navIo = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          navLinks.forEach((l) => l.classList.toggle('active', l.dataset.nav === entry.target.id));
        }
      });
    }, { rootMargin: '-32% 0px -56% 0px' });
    targets.forEach(({ el }) => navIo.observe(el));
  }

  // Ctrl+K 快速命令面板
  wireCommandPalette();
}

function wireCommandPalette() {
  const modal = $('cmd-modal');
  const input = $('cmd-input');
  const list = $('cmd-list');
  const openBtn = $('cmd-open-btn');
  if (!modal || !input || !list) return;

  const commands = [
    { download: true, label: '立即下载 Windows 安装包', sub: '当前首装包', keys: '下载 download install windows', run: () => { window.location.href = state.downloadHref; } },
    { download: true, label: '复制安装包下载直链', sub: '发往其他 Windows 电脑', keys: '复制 链接 url link', run: () => copyToClipboard(state.downloadHref, '已复制安装包直链') },
    { download: true, label: '复制 SHA-256 校验码', sub: '核对安装包完整性', keys: 'sha256 hash 校验 安全', run: () => copyToClipboard(getActiveChecksumInfo().hash, '已复制 SHA-256 校验码') },
    { download: true, label: '复制 PowerShell 校验命令', sub: 'Get-FileHash 计算哈希', keys: 'powershell 终端 命令 sha', run: copyChecksumCommand },
    { label: '跳转到：价格与限时免费公测', sub: '#pricing', keys: '价格 会员 30元 公测 兑换 收费', run: () => { window.location.hash = '#pricing'; } },
    { label: '跳转到：公告、条款与隐私说明', sub: '#notices', keys: '公告 条款 退款 隐私 备案', run: () => { window.location.hash = '#notices'; } },
    { label: '跳转到：交互式工作台预览', sub: '#showcase', keys: '工作台 预览 演示 demo', run: () => { window.location.hash = '#showcase'; } },
    { label: '跳转到：九步制片管线与能力', sub: '#pipeline', keys: '管线 流程 功能 剧本 分镜', run: () => { window.location.hash = '#pipeline'; } },
    { label: '跳转到：模型与三条算力路线', sub: '#routes', keys: '模型 算力 gpu api 本地', run: () => { window.location.hash = '#routes'; } },
    { label: '跳转到：发版中心与更新日志', sub: '#changelog', keys: '版本 更新 日志 热更', run: () => { window.location.hash = '#changelog'; } },
    { label: '跳转到：安装指引与系统配置', sub: '#quickstart', keys: '安装 配置 显卡 内存 smartscreen', run: () => { window.location.hash = '#quickstart'; } },
    { label: '跳转到：常见问题 FAQ', sub: '#faq', keys: 'faq 问答 隐私 扣费 回滚', run: () => { window.location.hash = '#faq'; } },
  ];

  function renderCmdList(query) {
    const q = String(query || '').trim().toLowerCase();
    const filtered = q
      ? commands.filter((c) => (`${c.label} ${c.sub} ${c.keys}`).toLowerCase().includes(q))
      : commands;
    list.innerHTML = filtered.length
      ? filtered.map((c, idx) => `
          <button type="button" class="cmd-item" data-cmd-idx="${idx}" ${c.download && !state.downloadHref ? 'disabled' : ''}>
            <span>${escapeHtml(c.label)}</span>
            <span class="cmd-item-sub mono">${c.download && !state.downloadHref ? '首装包暂不可用' : escapeHtml(c.sub)}</span>
          </button>
        `).join('')
      : '<div style="padding:18px;text-align:center;font-size:13px;color:var(--text-3);">没有匹配的快捷项</div>';

    list.querySelectorAll('.cmd-item').forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        closeModal();
        if (filtered[idx].download && !state.downloadHref) return showToast('首装包暂不可用');
        filtered[idx].run();
      });
    });
  }

  function openModal() {
    modal.hidden = false;
    input.value = '';
    renderCmdList('');
    setTimeout(() => input.focus(), 10);
  }

  function closeModal() {
    modal.hidden = true;
  }

  state.refreshCommands = () => { if (!modal.hidden) renderCmdList(input.value); };
  if (openBtn) openBtn.addEventListener('click', openModal);
  modal.querySelectorAll('[data-cmd-close]').forEach((el) => el.addEventListener('click', closeModal));
  input.addEventListener('input', () => renderCmdList(input.value));
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (modal.hidden) openModal(); else closeModal();
    } else if (e.key === 'Escape' && !modal.hidden) {
      closeModal();
    }
  });
}

// =========================================================================
// 8. 主初始化：实时同步腾讯云 COS manifest.json + download.json
// =========================================================================
function renderHotUpdate(manifest) {
  const version = manifest ? `v${manifest.version}` : '—';
  const full = manifest?.schema === 1;
  const sizes = {
    code: full ? manifest.size : manifest?.layers.code.size || 0,
    deps: manifest?.layers?.deps?.size || 0,
    packs: manifest?.layers?.packs?.size || 0,
  };
  const total = sizes.code + sizes.deps + sizes.packs;
  const label = full ? '整包' : '代码层';
  $('nav-version').textContent = manifest ? version : 'Windows x64';
  $('meta-latest-version').textContent = version;
  $('meta-built-at').textContent = formatDate(manifest?.built_at);
  $('hero-eyebrow-text').textContent = `Windows 10 / 11（64 位）桌面端${manifest ? ` · 在线热更 ${version}` : ''}`;
  $('meta-sig-badge').hidden = !manifest;
  $('meta-git-short').hidden = !manifest?.git;
  $('meta-git-short').textContent = manifest?.git ? `git ${manifest.git.slice(0, 7)}` : '';
  $('meta-hot-size').textContent = manifest ? `${label} ${formatBytes(sizes.code)}` : '—';
  $('metric-hot-size').textContent = formatBytes(sizes.code);
  $('metric-hot-label').textContent = manifest ? `热更${label} · 下载量以客户端为准` : '热更信息暂不可用';
  $('meta-runtime-info').textContent = manifest?.runtime ? `Node ${manifest.runtime}` : '—';
  $('metric-runtime').textContent = manifest?.runtime ? `Node ${manifest.runtime.split('.')[0]} 内置` : '—';
  $('layer-code-label').textContent = full ? '整包更新' : 'code 代码层';
  for (const [name, bytes] of Object.entries(sizes)) {
    $(`layer-${name}-size`).textContent = formatBytes(bytes);
    $(`layer-${name}-bar`).style.width = bytes ? `${(bytes / total) * 100}%` : '0%';
  }
  if (manifest) renderStructuredNotes(manifest.notes, version);
  else $('release-notes').textContent = '热更清单暂不可用，未能获取更新说明。';
  $('sync-badge').textContent = manifest ? `热更已同步 · ${version}` : '热更清单暂不可用';
  $('footer-sync-meta').textContent = manifest ? `COS ap-shanghai · 在线热更 ${version}` : '热更清单暂不可用';
}

function renderDownload(download, href) {
  for (const id of ['download-btn', 'footer-download-btn', 'nav-download-btn']) {
    const link = $(id);
    link.classList.toggle('disabled', !download);
    if (download) {
      link.href = href;
      link.removeAttribute('aria-disabled');
    } else {
      link.removeAttribute('href');
      link.setAttribute('aria-disabled', 'true');
    }
  }
  const kind = download?.kind === 'portable' ? '便携版' : '安装向导';
  const size = formatBytes(download?.size);
  const sub = download ? `v${download.version} · ${kind} · ${size}` : '首装包暂不可下载';
  $('download-btn-sub').textContent = sub;
  $('footer-download-sub').textContent = sub;
  $('meta-installer-info').textContent = download ? `v${download.version} · ${size}` : '首装包暂不可用';
  $('copy-link-btn').disabled = !download;
  $('verify-result').className = 'verify-result mono';
  $('verify-result').textContent = '';
  updateChecksumView();
  state.refreshCommands?.();
}

let releaseRequest = 0;
async function syncReleaseData() {
  const request = ++releaseRequest;
  const [manifestRes, downloadRes] = await Promise.allSettled([
    fetchJson(`${UPDATE_BASE}/manifest.json`),
    fetchJson(`${UPDATE_BASE}/download.json`),
  ]);
  if (request !== releaseRequest) return;
  // 首装和热更可独立发布或撤回，每次用本轮有效清单重绘，避免沿用旧直链或校验码。
  const manifest = manifestRes.status === 'fulfilled' && validManifest(manifestRes.value) ? manifestRes.value : null;
  const href = downloadRes.status === 'fulfilled' ? resolveDownloadUrl(downloadRes.value) : '';
  const download = href ? downloadRes.value : null;
  Object.assign(state, { manifest, download, downloadHref: href, hashTarget: 'zip' });
  renderHotUpdate(manifest);
  renderDownload(download, href);
  renderVersionHistory(manifest, download);

  const newer = manifest && download && compareSemver(manifest.version, download.version) > 0;
  $('hot-update-hint').hidden = !newer;
  $('hot-update-hint').textContent = newer
    ? `首装包为 v${download.version}，在线热更为 v${manifest.version}。启动后请在客户端确认更新，实际下载量和兼容性以客户端提示为准。`
    : '';
  const warnings = [];
  if (!download) warnings.push('首装包清单暂不可用，已禁用无效下载，请稍后重试或查看安装指引。');
  if (!manifest) warnings.push('热更清单暂不可用，无法确认在线版本。');
  const warningText = warnings.join(' ');
  const errEl = $('status-error');
  if (errEl) {
    errEl.textContent = warningText;
    errEl.hidden = !warnings.length;
  }
  const errBox = $('status-error-box');
  if (errBox) errBox.hidden = !warnings.length;
}

// =========================================================================
// 9. 独立同步商业报价与公测政策（与 COS 下载清单完全隔离，互不阻塞）
// =========================================================================
function isStaticOnlyHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  return /(?:^|\.)(?:github\.io|gitee\.io|pages\.dev)$/.test(host);
}

function resolvePublicOfferUrl() {
  if (typeof window !== 'undefined' && typeof window.YF_PUBLIC_OFFER_URL === 'string' && window.YF_PUBLIC_OFFER_URL.trim()) {
    return window.YF_PUBLIC_OFFER_URL.trim();
  }
  const proto = String(window?.location?.protocol || '');
  if (proto === 'http:' || proto === 'https:') {
    const sec = $('pricing');
    const attr = sec?.getAttribute?.('data-offer-url');
    if (attr) {
      if (attr.startsWith('/') && isStaticOnlyHost(window?.location?.hostname)) {
        return '';
      }
      return new URL(attr, `${window.location.origin}/`).href;
    }
  }
  return '';
}

function validPublicOffer(o) {
  return Boolean(
    o && typeof o === 'object'
    && typeof o.stage === 'string'
    && Number.isFinite(Number(o.policy_revision_id))
    && o.offer && Number.isFinite(Number(o.offer.amount_fen)) && Number(o.offer.amount_fen) > 0,
  );
}

function renderPublicOffer(offer, errMsg = '') {
  const syncBadge = $('offer-sync-badge');
  const errBanner = $('offer-error-banner');
  const stageBadge = $('offer-stage-badge');
  const heroBadge = $('hero-offer-badge');
  const heroSummary = $('hero-offer-summary');
  const policyVer = $('offer-policy-ver');
  const priceMain = $('offer-price-main');
  const durationUnit = $('offer-duration-unit');
  const betaWindow = $('offer-beta-window');
  const noticeText = $('offer-notice-text');
  const primaryCta = $('offer-primary-cta');
  const primaryMain = $('offer-primary-cta-main');
  const primarySub = $('offer-primary-cta-sub');
  const secondaryText = $('offer-secondary-cta-text');
  const termsVer = $('offer-terms-version');
  const refundEl = $('offer-refund-policy');
  const noticesList = $('public-notices-list');

  if (!offer) {
    if (syncBadge) syncBadge.textContent = errMsg ? '报价与公测状态待同步' : '默认口径 · 待同步云端政策';
    if (errBanner) {
      errBanner.textContent = errMsg
        ? '报价与公测实时状态暂不可用，请稍后刷新核对；当前仍可正常下载安装桌面端（暂停展示支付入口）。'
        : '';
      errBanner.hidden = !errMsg;
    }
    if (errMsg && primaryCta) {
      primaryCta.classList.add('disabled');
      primaryCta.setAttribute('aria-disabled', 'true');
      primaryCta.removeAttribute('href');
      if (primaryMain) primaryMain.textContent = '报价状态待同步，暂不开放购买';
      if (primarySub) primarySub.textContent = '请稍后刷新核对最新价格与公测期限';
    }
    return;
  }

  if (errBanner) { errBanner.hidden = true; errBanner.textContent = ''; }
  const yuan = (Number(offer.offer.amount_fen) / 100).toFixed(offer.offer.amount_fen % 100 === 0 ? 0 : 2);
  const days = Number(offer.offer.duration_days || 30);
  const isCommercialLive = offer.stage === 'commercial_live';
  const canBuy = isCommercialLive && offer.sales_enabled === true;

  if (priceMain) priceMain.textContent = `¥${yuan}`;
  if (durationUnit) durationUnit.textContent = `/ ${days} 天（${days}×24 小时 · 到期手动续费）`;
  if (policyVer) policyVer.textContent = `政策版本 #${offer.policy_revision_no || offer.policy_revision_id}`;
  if (termsVer && offer.terms_version) termsVer.textContent = `条款版本：${offer.terms_version}`;
  if (refundEl && offer.refund_policy_text) refundEl.textContent = offer.refund_policy_text;
  if (noticeText && offer.notice_text) noticeText.textContent = offer.notice_text;

  if (isCommercialLive) {
    if (stageBadge) { stageBadge.textContent = canBuy ? '正式运营 · 标准会员' : '正式运营 · 收款维护中'; }
    if (heroBadge) heroBadge.textContent = canBuy ? '正式版开放' : '收款维护中';
    if (syncBadge) syncBadge.textContent = `云端政策已同步 · 正式运营`;
    if (betaWindow) {
      betaWindow.textContent = canBuy
        ? `当前已进入正式运营，标准会员 ¥${yuan} / ${days} 天手动续费，新用户可主动领取 1 次 72 小时试用。`
        : '当前收款通道临时暂停维护，既有会员与本地项目、查单及退款均不受影响。';
    }
    if (heroSummary) {
      heroSummary.textContent = `付费软件 · 标准会员正式价 ¥${yuan} / ${days} 天 · 到期手动续费绝不自动扣款 · 模型 API 与云 GPU 第三方另付费`;
    }
    if (primaryCta) {
      if (canBuy) {
        primaryCta.classList.remove('disabled');
        primaryCta.removeAttribute('aria-disabled');
        primaryCta.href = '/portal/';
        if (primaryMain) primaryMain.textContent = `开通／续费 ${days} 天（¥${yuan}）`;
        if (primarySub) primarySub.textContent = '支持客户端或会员中心微信扫码 · 到期不自动扣费';
      } else {
        primaryCta.classList.add('disabled');
        primaryCta.setAttribute('aria-disabled', 'true');
        primaryCta.removeAttribute('href');
        if (primaryMain) primaryMain.textContent = '收款通道维护中（暂不新建订单）';
        if (primarySub) primarySub.textContent = '已有会员与本地项目不受影响';
      }
    }
    if (secondaryText) secondaryText.textContent = '领取 72 小时试用 / 兑换时长';
  } else {
    const betaEnd = offer.beta_end_display || '以云端政策为准';
    const stageLabel = offer.stage === 'notice_pending' ? '公测中 · 已发转正预告' : '限时免费公测中';
    if (stageBadge) stageBadge.textContent = stageLabel;
    if (heroBadge) heroBadge.textContent = stageLabel;
    if (syncBadge) syncBadge.textContent = `云端政策已同步 · 免费至 ${betaEnd}`;
    if (betaWindow) {
      betaWindow.textContent = offer.stage === 'notice_pending' && offer.scheduled_live_display
        ? `免费开放至 ${betaEnd}，计划于 ${offer.scheduled_live_display} 正式开放 ¥${yuan} / ${days} 天手动购买。公测期不消耗个人兑换时长。`
        : `现在参加免费公测，标准会员功能免费开放至 ${betaEnd}。无须绑卡，到期不会自动扣费；个人兑换时长在公测期暂停消耗。`;
    }
    if (heroSummary) {
      heroSummary.textContent = `付费软件 · 正式价 ¥${yuan} / ${days} 天 · 免费公测至 ${betaEnd} · 不自动扣费 · 模型 API 与云 GPU 第三方另付费`;
    }
    if (primaryCta) {
      primaryCta.classList.remove('disabled');
      primaryCta.removeAttribute('aria-disabled');
      primaryCta.href = '#download-btn';
      if (primaryMain) primaryMain.textContent = '免费参加公测（客户端内一键加入）';
      if (primarySub) primarySub.textContent = `公测期关闭收费购买 · 免费至 ${betaEnd}`;
    }
    if (secondaryText) secondaryText.textContent = '兑换会员时长与查看公告';
  }

  if (noticesList && Array.isArray(offer.notices) && offer.notices.length) {
    noticesList.innerHTML = offer.notices.map((n) => `
      <div class="notice-entry">
        <div class="notice-entry-head mono">
          <strong>${escapeHtml(n.title)}</strong>
          <span>${escapeHtml(n.published_display || '')}</span>
        </div>
        <p>${escapeHtml(n.body_md)}</p>
      </div>
    `).join('');
  }
}

let offerRequest = 0;
async function syncPublicOffer(customUrl = '') {
  const url = String(customUrl || resolvePublicOfferUrl() || '').trim();
  if (!url) return null;
  const reqId = ++offerRequest;
  try {
    const json = await fetchJson(url);
    if (reqId !== offerRequest) return null;
    const payload = json && typeof json === 'object' && 'data' in json ? json.data : json;
    if (!validPublicOffer(payload)) throw new Error('invalid_offer_payload');
    state.publicOffer = payload;
    renderPublicOffer(payload, '');
    return payload;
  } catch (err) {
    if (reqId !== offerRequest) return null;
    state.publicOffer = null;
    renderPublicOffer(null, err?.message || 'offer_unavailable');
    return null;
  }
}

function boot() {
  applyOsHint();
  renderWorkbenchStage('bible');
  initPipeline();
  renderRoute('api');
  wireChecksumLab();
  wireUiInteractions();
  const retryReleaseBtn = $('retry-release-btn');
  if (retryReleaseBtn) {
    retryReleaseBtn.addEventListener('click', () => {
      showToast('正在重新同步发布源…');
      void syncReleaseData();
    });
  }
  const offerUrl = resolvePublicOfferUrl();
  if (offerUrl) void syncPublicOffer(offerUrl);
  return syncReleaseData();
}

boot();
