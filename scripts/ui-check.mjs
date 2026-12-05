/** 全页面 UI 巡检: 自启 preview, 逐路由截图 + 收集页面错误 */
import puppeteer from 'puppeteer-core';
import { existsSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';

const PORT = 5199;
const exe = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => existsSync(p));
mkdirSync('shots', { recursive: true });

const server = spawn('cmd.exe', ['/c', 'npm run preview'], { cwd: process.cwd(), stdio: 'ignore' });
const waitForServer = async (timeoutMs = 60000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/`); if (r.ok) return; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error('preview 未启动');
};
await waitForServer();

const routes = [
  { hash: '#/panels', name: '1-panels', wait: 3000 },
  { hash: '#/defects', name: '2-defects', wait: 3000 },
  { hash: '#/imaging', name: '3-imaging', wait: 10000 },
  { hash: '#/detect', name: '4-detect', wait: 10000 },
  { hash: '#/eye', name: '5-eye', wait: 50000 },
  { hash: '#/stats', name: '6-stats', wait: 4000 },
];

const browser = await puppeteer.launch({
  executablePath: exe, headless: true,
  args: ['--enable-unsafe-webgpu', '--disable-gpu-sandbox', '--no-first-run', '--window-size=1680,1050'],
  protocolTimeout: 180000,
});
const page = await browser.newPage();
await page.setViewport({ width: 1680, height: 1050, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => { errors.push(String(e.stack || e.message)); console.log('PAGEERROR:', String(e).slice(0, 600)); });
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE.ERROR:', m.text().slice(0, 400)); });

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await new Promise((r) => setTimeout(r, 2500));
for (const r of routes) {
  await page.evaluate((h) => { location.hash = h; }, r.hash);
  await new Promise((res) => setTimeout(res, r.wait));
  await page.screenshot({ path: `shots/${r.name}.png` });
  console.log('shot', r.name);
}
console.log('\n页面错误数:', errors.length);
for (const e of errors.slice(0, 10)) console.log('---\n', e.slice(0, 500));
await browser.close();
try { spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* noop */ }
setTimeout(() => process.exit(errors.length ? 1 : 0), 800);
