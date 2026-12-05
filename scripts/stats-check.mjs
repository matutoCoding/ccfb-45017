/** 统计页端到端验证: 浏览器内跑快速评估(GPU), 等待 KPI 与曲线, 整页截图 */
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';

const PORT = 5199;
const exe = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => existsSync(p));

const server = spawn('cmd.exe', ['/c', 'npm run preview'], { cwd: process.cwd(), stdio: 'ignore' });
const waitServer = async () => {
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/`); if (r.ok) return; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error('server not ready');
};
await waitServer();

const browser = await puppeteer.launch({
  executablePath: exe, headless: true,
  args: ['--enable-unsafe-webgpu', '--disable-gpu-sandbox', '--no-first-run', '--window-size=1680,1050'],
  protocolTimeout: 300000,
});
const page = await browser.newPage();
await page.setViewport({ width: 1680, height: 1050 });
const errors = [];
page.on('pageerror', (e) => { errors.push(String(e)); console.log('PAGEERROR:', String(e).slice(0, 700)); });
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE.ERROR:', m.text().slice(0, 300)); });

await page.goto(`http://127.0.0.1:${PORT}/#/stats`, { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 3000));

// 点击“运行统计评估”
const clicked = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('button')];
  const b = btns.find((x) => x.textContent && x.textContent.includes('运行统计评估'));
  if (b) { b.click(); return true; }
  return false;
});
console.log('点击运行:', clicked);

try {
await page.waitForFunction(() => {
  const vals = [...document.querySelectorAll('.kpi-value')].map((e) => (e.textContent || '').trim());
  return vals.length >= 4 && /^\d+(\.\d+)?%$/.test(vals[0] || '');
}, { timeout: 240000 });
await new Promise((r) => setTimeout(r, 5000));

const kpis = await page.$$eval('.kpi-value', (els) => els.slice(0, 4).map((e) => (e.textContent || '').trim()));
console.log('KPI:', JSON.stringify(kpis));
const progress = await page.$eval('.progress-label', (e) => e.textContent).catch(() => '');
console.log('进度末态:', progress);
const errs = await page.evaluate(() => window.__statsErrors || []);
await page.screenshot({ path: 'shots/7-stats-result.png', fullPage: true });
console.log('截图 shots/7-stats-result.png');

// 再切到检测页截图(验证标签稀疏化)
await page.evaluate(() => { location.hash = '#/imaging'; });
await new Promise((r) => setTimeout(r, 12000));
await page.evaluate(() => { location.hash = '#/detect'; });
await new Promise((r) => setTimeout(r, 14000));
await page.screenshot({ path: 'shots/8-detect-clean.png' });
console.log('截图 shots/8-detect-clean.png');
} catch (e) {
  console.error('统计验证异常:', e.message);
  await page.screenshot({ path: 'shots/7-stats-timeout.png', fullPage: true }).catch(() => {});
  const kpis = await page.$$eval('.kpi-value', (els) => els.slice(0, 4).map((e) => (e.textContent || '').trim())).catch(() => []);
  console.log('当前 KPI:', JSON.stringify(kpis));
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  try { spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* noop */ }
  setTimeout(() => process.exit(process.exitCode ?? (errors.length ? 1 : 0)), 800);
}
