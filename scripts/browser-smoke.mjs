// 浏览器冒烟：通过 CDP 驱动本机 Edge 无头加载应用，收集控制台错误、检查渲染、触发一次拍摄
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9223;
const PROFILE = 'C:\\Users\\Administrator\\AppData\\Local\\Temp\\edge-cdp-profile';
const URL = 'http://127.0.0.1:5173/';

const edge = spawn(EDGE, [
  '--headless=new', '--no-sandbox', '--no-first-run', '--disable-extensions',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--window-size=1600,1000', URL,
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(path) {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}${path}`); if (r.ok) return await r.json(); } catch {}
    await sleep(500);
  }
  throw new Error('CDP endpoint not ready');
}

const errors = [];
const logs = [];
try {
  await getJson('/json/version');
  let targets = await getJson('/json');
  let page = targets.find((t) => t.type === 'page' && t.url.includes('127.0.0.1:5173')) ?? targets.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target: ' + JSON.stringify(targets.map((t) => t.url)));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let msgId = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push('EXCEPTION: ' + JSON.stringify(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text));
    }
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) {
      logs.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
      errors.push('LOG: ' + m.params.entry.text);
    }
  };
  const send = (method, params = {}) => new Promise((res) => { const id = ++msgId; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');

  // 等待应用挂载
  let state = null;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    const r = await send('Runtime.evaluate', { expression: `({
      boot: !!document.getElementById('boot'),
      nav: document.querySelectorAll('.nav-item').length,
      h1: document.querySelector('.topbar h1')?.textContent ?? '',
      badge: document.getElementById('gpu-badge')?.textContent ?? '',
      cards: document.querySelectorAll('.card').length,
      canvases: document.querySelectorAll('canvas').length,
      bodyLen: document.body.innerHTML.length,
    })`, returnByValue: true });
    state = r.result?.result?.value;
    if (state?.nav >= 6 && !state.boot) break;
  }
  console.log('BOOT STATE:', JSON.stringify(state, null, 2));
  console.log('CONSOLE ERRORS:', errors.length ? '\n' + errors.join('\n') : 'none');
  console.log('CONSOLE WARNINGS:', logs.slice(0, 10).join('\n') || 'none');

  // 切到检测页看看（hash 路由）
  await send('Runtime.evaluate', { expression: `location.hash = '#/detect'` });
  await sleep(1500);
  const detState = await send('Runtime.evaluate', { expression: `({
    h2: [...document.querySelectorAll('.card-head h2')].map(e=>e.textContent).slice(0,8),
    sliders: document.querySelectorAll('input[type=range]').length,
    empty: !!document.querySelector('.empty-hint'),
  })`, returnByValue: true });
  console.log('DETECT PAGE:', JSON.stringify(detState.result?.result?.value, null, 2));

  // 回成像页并点击拍摄（无头可能无 WebGPU → CPU 回退，1080p）
  await send('Runtime.evaluate', { expression: `location.hash = '#/imaging'` });
  await sleep(1200);
  const click = await send('Runtime.evaluate', { expression: `(() => {
    const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('拍摄面板'));
    if (!b) return 'no-button'; b.click(); return 'clicked';
  })()`, returnByValue: true });
  console.log('SHOOT CLICK:', click.result?.result?.value);

  let shootState = null;
  for (let i = 0; i < 100; i++) {
    await sleep(1000);
    const r = await send('Runtime.evaluate', { expression: `({
      toasts: [...document.querySelectorAll('.toast')].map(t=>t.textContent),
      stats: [...document.querySelectorAll('.stat-card .stat-value')].map(e=>e.textContent).slice(0,6),
      busy: !!document.querySelector('.spinner'),
      canvases: [...document.querySelectorAll('canvas')].map(c=>[c.width,c.height]),
    })`, returnByValue: true });
    shootState = r.result?.result?.value;
    const done = shootState?.stats?.some((s) => s && /%|ms/.test(s)) && !shootState.busy;
    if (done && i > 5) break;
  }
  console.log('AFTER SHOOT:', JSON.stringify(shootState, null, 2));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  if (shot.result?.data) writeFileSync('scripts/browser-shot.png', Buffer.from(shot.result.data, 'base64'));
  ws.close();
} catch (e) {
  console.error('SMOKE FAIL:', e);
  process.exitCode = 1;
} finally {
  edge.kill();
  setTimeout(() => process.exit(process.exitCode ?? 0), 500);
}
