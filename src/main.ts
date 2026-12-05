import './styles.css';
import { startApp } from './app';
import { state } from './state';
import { runSmoke } from './smoke';

const root = document.getElementById('app')!;

state
  .init()
  .then(() => {
    startApp(root);
    document.title = 'OLED Mura 检测仿真系统 · WebGPU';
    if (new URLSearchParams(location.search).has('smoke')) {
      (window as unknown as { __MURA_SMOKE__: unknown }).__MURA_SMOKE__ = { run: runSmoke };
      runSmoke()
        .then((r) => {
          const pre = document.createElement('pre');
          pre.id = 'smoke-result';
          pre.textContent = 'SMOKE_OK ' + JSON.stringify(r);
          document.body.appendChild(pre);
        })
        .catch((e) => {
          const pre = document.createElement('pre');
          pre.id = 'smoke-result';
          pre.textContent = 'SMOKE_FAIL ' + (e?.stack || e?.message || String(e));
          document.body.appendChild(pre);
        });
    }
  })
  .catch((e) => {
    console.error('初始化失败', e);
    root.innerHTML = `<div style="padding:40px;color:#f87171;font-family:system-ui">系统初始化失败: ${String(e)}</div>`;
  });
