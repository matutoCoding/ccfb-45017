/** 应用外壳 + hash 路由(六个页面) */
import { h, icon } from './ui/dom';
import { state } from './state';
import { renderPanelsPage } from './pages/panels';
import { renderDefectsPage } from './pages/defects';
import { renderImagingPage } from './pages/imaging';
import { renderDetectPage } from './pages/detect';
import { renderEyePage } from './pages/eye';
import { renderStatsPage } from './pages/stats';

export interface RouteDef {
  hash: string;
  path: string;
  label: string;
  icon: string;
  render: (root: HTMLElement) => void | (() => void);
}

export const ROUTES: RouteDef[] = [
  { hash: '#/panels', path: '/panels', label: '面板录入', icon: 'panel', render: renderPanelsPage },
  { hash: '#/defects', path: '/defects', label: '缺陷库', icon: 'defect', render: renderDefectsPage },
  { hash: '#/imaging', path: '/imaging', label: '成像仿真', icon: 'camera', render: renderImagingPage },
  { hash: '#/detect', path: '/detect', label: '检测算法', icon: 'detect', render: renderDetectPage },
  { hash: '#/eye', path: '/eye', label: '人眼对比', icon: 'eye', render: renderEyePage },
  { hash: '#/stats', path: '/stats', label: '统计分析', icon: 'chart', render: renderStatsPage },
];

function currentRoute(): RouteDef {
  const hsh = location.hash || '#/imaging';
  return ROUTES.find((r) => hsh.startsWith(r.hash)) ?? ROUTES[2];
}

export function startApp(root: HTMLElement): void {
  const content = h('main', { class: 'content', id: 'page-content' });
  const topTitle = h('h1', { text: '' });
  const topCrumb = h('span', { class: 'crumb', text: '' });
  const backendPill = h('div', { class: 'row', style: { gap: '8px' } }, [
    h('span', { class: 'dot', id: 'backend-dot' }),
    h('span', { id: 'backend-text', text: '初始化后端…' }),
  ]);
  const busyPill = h('div', { class: 'row', id: 'busy-pill', style: { display: 'none', gap: '8px', color: 'var(--accent)', fontSize: '12.5px' } }, [
    h('span', { class: 'spin' }), h('span', { id: 'busy-label', text: '处理中…' }),
  ]);

  const nav = h('nav', { class: 'nav' }, ROUTES.map((r) =>
    h('a', {
      class: 'nav-item', href: r.hash, dataset: { path: r.path },
      onclick: () => { /* hashchange 处理 */ },
    }, [icon(r.icon, 18), h('span', { text: r.label })]),
  ));

  const sidebar = h('aside', { class: 'sidebar' }, [
    h('div', { class: 'brand' }, [
      h('div', { class: 'brand-logo' }, [icon('detect', 22)]),
      h('div', {}, [
        h('div', { class: 'brand-title', text: 'OLED Mura 检测' }),
        h('div', { class: 'brand-sub', text: 'WebGPU · WGSL · IndexedDB' }),
      ]),
    ]),
    nav,
    h('div', { class: 'nav-sep' }),
    h('div', { class: 'sidebar-foot' }, [
      h('div', { class: 'backend-pill' }, [
        h('span', { class: 'dot ok', id: 'sidebar-dot' }),
        h('span', { id: 'sidebar-backend', text: '后端初始化中' }),
      ]),
      h('div', { text: '仿真数据均为程序生成' }),
      h('div', { text: '带已知真值 · 可复现种子' }),
      h('div', { style: { marginTop: '6px' } }, [
        h('a', { href: '#/stats', style: { color: 'var(--accent)', textDecoration: 'none' }, text: '验收指标 →' }),
      ]),
    ]),
  ]);

  const topbar = h('header', { class: 'topbar' }, [
    h('div', {}, [topTitle, h('div', { style: { marginTop: '2px' } }, [topCrumb])]),
    h('div', { class: 'topbar-right' }, [busyPill, backendPill]),
  ]);

  const main = h('div', { class: 'main' }, [topbar, content]);
  root.appendChild(h('div', { id: 'app-shell', style: { display: 'contents' } }, [sidebar, main]));

  let cleanup: (() => void) | null = null;

  function route(): void {
    if (cleanup) { try { cleanup(); } catch { /* noop */ } cleanup = null; }
    const r = currentRoute();
    topTitle.textContent = r.label;
    topCrumb.textContent = 'OLED Mura 检测仿真系统';
    document.querySelectorAll('.nav-item').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.path === r.path);
    });
    content.innerHTML = ''; // 关键: 切换路由时移除旧页面
    content.scrollTop = 0;
    const maybeCleanup = r.render(content);
    cleanup = typeof maybeCleanup === 'function' ? maybeCleanup : null;
  }

  window.addEventListener('hashchange', route);
  if (!location.hash) location.hash = '#/imaging';
  route();

  // 全局状态 -> 顶栏
  state.subscribe(() => {
    const s = state.session;
    const dot = document.getElementById('backend-dot');
    const txt = document.getElementById('backend-text');
    const sdot = document.getElementById('sidebar-dot');
    const stxt = document.getElementById('sidebar-backend');
    if (txt) txt.textContent = s.backendLabel;
    if (stxt) stxt.textContent = s.backendLabel;
    const cls = s.backendKind === 'webgpu' ? 'dot ok' : 'dot warn';
    if (dot) dot.className = cls;
    if (sdot) sdot.className = cls;
    const bp = document.getElementById('busy-pill') as HTMLElement | null;
    if (bp) bp.style.display = s.busy ? 'flex' : 'none';
    const bl = document.getElementById('busy-label');
    if (bl) bl.textContent = s.busyLabel || '处理中…';
  });
}
