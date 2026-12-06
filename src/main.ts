// 应用入口：骨架 + 侧边导航 + hash 路由 + 启动
import './styles.css';
import { createAppContext, type AppContext, type PageId } from './app/context';
import { h, clear } from './ui/dom';
import { mountPanelPage } from './pages/panel-page';
import { mountLibraryPage } from './pages/library-page';
import { mountImagingPage } from './pages/imaging-page';
import { mountDetectPage } from './pages/detect-page';
import { mountEyePage } from './pages/eye-page';
import { mountStatsPage } from './pages/stats-page';

const PAGES: { id: PageId; label: string; icon: string; title: string; sub: string }[] = [
  { id: 'panel', label: '面板录入', icon: '▦', title: '面板与像素结构', sub: '尺寸 / 分辨率 / RGB 条状 / 钻石排列' },
  { id: 'library', label: '缺陷库', icon: '◎', title: '缺陷库与真值生成', sub: '点 / 线 / 块 Mura，亮暗、大小、对比度可调' },
  { id: 'imaging', label: '成像仿真', icon: '◉', title: '相机成像仿真', sub: '分辨率 / 镜头 / 对焦 / 曝光 / 平场 / 摩尔纹' },
  { id: 'detect', label: '检测算法', icon: '◈', title: 'Mura 检测算法', sub: '背景估计 + 差分 + 阈值 + 尺寸过滤（WGSL）' },
  { id: 'eye', label: '人眼对比', icon: '👁', title: 'SEMU 人眼可见度对比', sub: 'SEMU/JND 标准 · 灰阶 · 色偏 · 人机判定一致性' },
  { id: 'stats', label: '统计分析', icon: '📈', title: '漏检 / 误检统计与参数曲线', sub: 'KPI 门禁 · 多参数对比 · 运行记录（IndexedDB）' },
];

const mountFns: Record<PageId, (ctx: AppContext, root: HTMLElement) => void> = {
  panel: mountPanelPage,
  library: mountLibraryPage,
  imaging: mountImagingPage,
  detect: mountDetectPage,
  eye: mountEyePage,
  stats: mountStatsPage,
};

function currentRoute(): PageId {
  const hsh = location.hash.replace(/^#\/?/, '') as PageId;
  return PAGES.some((p) => p.id === hsh) ? hsh : 'imaging';
}

function renderShell(ctx: AppContext): { pageRoot: HTMLElement; titleEl: HTMLElement; subEl: HTMLElement } {
  const app = document.getElementById('app')!;
  clear(app);

  const pageRoot = h('main', { class: 'content', id: 'page-root' });
  const titleEl = h('h1', {}, '');
  const subEl = h('div', { class: 'crumb' }, '');
  const gpuBadge = h('span', { class: 'badge', id: 'gpu-badge' }, h('span', { class: 'dot' }), 'WebGPU 检测中…');

  const nav = h('nav', { class: 'nav' },
    ...PAGES.map((p) => h('a', {
      class: 'nav-item', href: `#/${p.id}`, dataset: { page: p.id },
      onClick: (e: Event) => { e.preventDefault(); location.hash = `#/${p.id}`; },
    }, h('span', { class: 'ico' }, p.icon), h('span', {}, p.label))),
  );

  const sidebar = h('aside', { class: 'sidebar' },
    h('div', { class: 'brand' },
      h('div', { class: 'brand-logo' }, '◐'),
      h('div', {},
        h('div', { class: 'brand-title' }, 'OLED Mura 仿真检测'),
        h('div', { class: 'brand-sub' }, 'WebGPU · WGSL · IndexedDB')),
    ),
    nav,
    h('div', { class: 'side-foot' },
      h('div', {}, '产线 Mura 检测仿真系统 v1.0'),
      h('div', { style: 'margin-top:4px' }, '成像/检测均在 WGSL 计算'),
    ),
  );

  const topbar = h('header', { class: 'topbar' },
    h('div', {}, titleEl, subEl),
    h('div', { class: 'topbar-spacer' }),
    gpuBadge,
  );

  const shell = h('div', { class: 'shell' }, sidebar, h('div', { class: 'main' }, topbar, pageRoot));
  app.append(shell);

  // GPU 状态徽标
  const s = ctx.state.gpu;
  gpuBadge.className = `badge ${s.available ? 'ok' : 'warn'}`;
  gpuBadge.replaceChildren(
    h('span', { class: 'dot' }),
    document.createTextNode(s.available
      ? `WebGPU · ${s.adapter || 'GPU'}`
      : `CPU 回退 · ${s.reason ? s.reason.slice(0, 40) : 'WebGPU 不可用'}`),
  );
  gpuBadge.title = s.reason ?? s.adapter ?? '';

  return { pageRoot, titleEl, subEl };
}

let ctx: AppContext | null = null;
let shellRefs: { titleEl: HTMLElement; subEl: HTMLElement } | null = null;

function route(): void {
  if (!ctx) return;
  const id = currentRoute();
  const meta = PAGES.find((p) => p.id === id)!;
  if (shellRefs) { shellRefs.titleEl.textContent = meta.title; shellRefs.subEl.textContent = meta.sub; }
  document.querySelectorAll<HTMLElement>('.nav-item').forEach((el) => {
    el.classList.toggle('active', el.dataset.page === id);
  });
  const root = document.getElementById('page-root')!;
  clear(root);
  const page = h('div', { class: 'page' });
  root.append(page);
  try {
    mountFns[id](ctx, page);
  } catch (e) {
    page.append(h('div', { class: 'card' }, h('div', { class: 'card-body' },
      h('h2', { class: 'bad-text' }, '页面加载失败'),
      h('pre', { style: 'white-space:pre-wrap;color:var(--bad);font-size:12px' }, e instanceof Error ? e.stack || e.message : String(e)))));
  }
  root.scrollTop = 0;
}

async function boot(): Promise<void> {
  const bootEl = document.getElementById('boot');
  try {
    ctx = await createAppContext((p) => { location.hash = `#/${p}`; });
    const refs = renderShell(ctx);
    shellRefs = { titleEl: refs.titleEl, subEl: refs.subEl };
    if (!location.hash) location.hash = '#/imaging';
    window.addEventListener('hashchange', route);
    route();
    bootEl?.remove();
    if (!ctx.state.gpu.available) {
      ctx.toast('未检测到 WebGPU，已启用 CPU 参考管线（功能完整，4K 较慢）', 'err', 6000);
    }
  } catch (e) {
    if (bootEl) bootEl.textContent = '启动失败：' + (e instanceof Error ? e.message : String(e));
    console.error(e);
  }
}

void boot();
