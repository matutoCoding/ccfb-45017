/**
 * WebGPU/WGSL 真实浏览器冒烟验收:
 *   npm run build && npm run gpu-smoke
 * 自动启动 vite preview, 用本机 Chrome/Edge 以 WebGPU 标志打开 ?smoke=1,
 * 读取 window.__MURA_SMOKE__ 的报告, 校验 WGSL 链路与漏检/耗时指标。
 */
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const PORT = 5199;
const URL = `http://127.0.0.1:${PORT}/?smoke=1#/stats`;
const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const exe = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!exe) { console.error('未找到 Chrome/Edge'); process.exit(2); }
console.log('浏览器:', exe);

function waitForServer(timeoutMs = 60000) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await fetch(URL.replace('/?smoke=1', '/'));
        if (r.ok) return resolve();
      } catch { /* retry */ }
      if (Date.now() - t0 > timeoutMs) return reject(new Error('preview server 未启动'));
      setTimeout(tick, 800);
    };
    tick();
  });
}

const server = spawn('cmd.exe', ['/c', 'npm run preview'], { cwd: process.cwd(), stdio: 'ignore' });
let browser;
try {
  await waitForServer();
  browser = await puppeteer.launch({
    executablePath: exe,
    headless: true,
    args: [
      '--enable-unsafe-webgpu',
      '--enable-features=WebGPU,VaapiVideoDecoder',
      '--disable-gpu-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1600,1000',
    ],
    protocolTimeout: 240000,
  });
  const page = await browser.newPage();
  const logs = [];
  page.on('console', (msg) => {
    const text = msg.text();
    logs.push(`[${msg.type()}] ${text}`);
    if (msg.type() === 'error' || /WGSL|WebGPU|shader/i.test(text)) console.log('  browser:', text.slice(0, 500));
  });
  page.on('pageerror', (err) => { logs.push(`[pageerror] ${err.stack || err.message}`); console.log('  pageerror:', String(err).slice(0, 800)); });

  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('#smoke-result', { timeout: 240000 });
  const raw = await page.$eval('#smoke-result', (el) => el.textContent || '');
  const line = raw.split('\n')[0];
  if (!line.startsWith('SMOKE_OK')) {
    console.error('冒烟失败:', raw.slice(0, 3000));
    console.error(logs.slice(-30).join('\n'));
    process.exitCode = 1;
  } else {
    const report = JSON.parse(line.slice('SMOKE_OK '.length));
    console.log('\n===== 浏览器冒烟报告 =====');
    console.log('WebGPU 可用:', report.webgpu, '| 后端:', report.backend, '|', report.deviceLabel);
    console.log('UA:', report.userAgent.slice(0, 120));
    for (const t of report.trials) {
      console.log(`  ${t.is4k ? '[4K]' : '[   ]'} ${t.name.slice(0, 34).padEnd(36)} ${t.w}x${t.h} 成像${String(t.imagingMs).padStart(6)}ms 残差${String(t.residualMs).padStart(6)}ms 检测${String(t.detectMs).padStart(5)}ms | 真${t.nTruth} TP${t.tp} FN${t.fn} FP${t.fp}${t.missed.length ? ' 漏:' + t.missed.join(',') : ''}`);
    }
    console.log(`\n汇总: 真值 ${report.pooled.truth} 漏检 ${report.pooled.miss} 漏检率 ${(report.pooled.missRate * 100).toFixed(2)}% 误检 ${report.pooled.fp}`);
    console.log(`4K 最大检测(残差+CC): ${report.max4kDetectMs} ms  目标<1000: ${report.passTime ? 'PASS' : 'FAIL'}`);
    console.log(`漏检<2%: ${report.passMiss ? 'PASS' : 'FAIL'}`);
    const gpuOk = report.backend === 'webgpu';
    console.log(`WGSL 链路: ${gpuOk ? 'PASS (WebGPU 后端实际执行)' : 'WARN (回退 CPU, WGSL 未在本环境执行)'}`);
    if (!report.passMiss || !report.passTime) process.exitCode = 1;
  }
} catch (e) {
  console.error('冒烟脚本异常:', e);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  try { server.kill(); } catch { /* noop */ }
  try { spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* noop */ }
  setTimeout(() => process.exit(process.exitCode ?? 0), 500);
}
