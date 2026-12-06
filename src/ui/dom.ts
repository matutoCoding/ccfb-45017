// 极简 DOM 构建与表单控件辅助（无框架）

export type Child = Node | string | null | undefined | false;

type HProps = Record<string, unknown> & {
  class?: string;
  dataset?: Record<string, string>;
  on?: Record<string, EventListener>;
};

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: HProps,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') el.className = v as string;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'on' && v) {
        for (const [ev, fn] of Object.entries(v as Record<string, EventListener>)) el.addEventListener(ev, fn);
      } else if (/^on[A-Z]/.test(k) && typeof v === 'function') {
        // 支持 React 风格 onClick / onInput 等
        el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'style' && typeof v === 'string') el.setAttribute('style', v);
      else if (k in el) {
        try { (el as unknown as Record<string, unknown>)[k] = v; } catch { el.setAttribute(k, String(v)); }
      } else {
        el.setAttribute(k, String(v));
      }
    }
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(c));
  }
  return el;
}

export function clear(el: HTMLElement): void {
  el.replaceChildren();
}

/** 数值滑块行：标签 + 滑块 + 数值；返回控件与取值函数 */
export function sliderRow(opts: {
  label: string; value: number; min: number; max: number; step?: number;
  unit?: string; hint?: string; onChange: (v: number) => void;
  format?: (v: number) => string; disabled?: boolean;
}): { row: HTMLElement; input: HTMLInputElement; setValue: (v: number) => void } {
  const fmt = opts.format ?? ((v: number) => `${v}${opts.unit ?? ''}`);
  const val = h('span', { class: 'ctrl-value' }, fmt(opts.value));
  const pct = ((opts.value - opts.min) / (opts.max - opts.min || 1)) * 100;
  const input = h('input', {
    type: 'range', min: String(opts.min), max: String(opts.max),
    step: String(opts.step ?? 1), value: String(opts.value),
    disabled: opts.disabled ?? false,
  }) as HTMLInputElement;
  input.style.setProperty('--fill', `${pct}%`);
  input.addEventListener('input', () => {
    const v = parseFloat(input.value);
    val.textContent = fmt(v);
    input.style.setProperty('--fill', `${((v - opts.min) / (opts.max - opts.min || 1)) * 100}%`);
    opts.onChange(v);
  });
  const row = h('div', { class: 'ctrl-row', title: opts.hint ?? '' },
    h('div', { class: 'ctrl-head' }, h('label', {}, opts.label), val),
    input,
    opts.hint ? h('div', { class: 'ctrl-hint' }, opts.hint) : null,
  );
  return {
    row, input,
    setValue: (v: number) => { input.value = String(v); val.textContent = fmt(v); input.style.setProperty('--fill', `${((v - opts.min) / (opts.max - opts.min || 1)) * 100}%`); },
  };
}

export function numberRow(opts: {
  label: string; value: number; min?: number; max?: number; step?: number;
  unit?: string; onChange: (v: number) => void;
}): HTMLElement {
  const input = h('input', {
    type: 'number', value: String(opts.value),
    min: opts.min !== undefined ? String(opts.min) : undefined,
    max: opts.max !== undefined ? String(opts.max) : undefined,
    step: String(opts.step ?? 1), class: 'num-input',
  }) as HTMLInputElement;
  input.addEventListener('change', () => opts.onChange(parseFloat(input.value) || 0));
  return h('div', { class: 'ctrl-row inline' }, h('label', {}, opts.label), input, opts.unit ? h('span', { class: 'unit' }, opts.unit) : null);
}

export function selectRow<T extends string | number>(opts: {
  label: string; value: T; options: { value: T; label: string }[];
  onChange: (v: T) => void;
}): HTMLElement {
  const sel = h('select', { class: 'select' }) as HTMLSelectElement;
  for (const o of opts.options) {
    const opt = h('option', { value: String(o.value) }, o.label) as HTMLOptionElement;
    if ( String(o.value) === String(opts.value)) opt.selected = true;
    sel.append(opt);
  }
  sel.addEventListener('change', () => {
    const raw = sel.value;
    const match = opts.options.find((o) => String(o.value) === raw);
    if (match) opts.onChange(match.value);
  });
  return h('div', { class: 'ctrl-row inline' }, h('label', {}, opts.label), sel);
}

export function button(label: string, onClick: () => void, kind: string = 'ghost', disabled = false): HTMLButtonElement {
  const b = h('button', { class: `btn btn-${kind}`, disabled }) as HTMLButtonElement;
  b.textContent = label;
  b.addEventListener('click', onClick);
  return b;
}

export function toggleRow(label: string, value: boolean, onChange: (v: boolean) => void, hint?: string): HTMLElement {
  const cb = h('input', { type: 'checkbox', checked: value }) as HTMLInputElement;
  cb.addEventListener('change', () => onChange(cb.checked));
  return h('label', { class: 'toggle-row', title: hint ?? '' }, cb, h('span', {}, label));
}

export function statCard(label: string, value: string, sub?: string, tone?: 'ok' | 'bad' | 'warn' | 'info'): HTMLElement {
  return h('div', { class: `stat-card ${tone ? `tone-${tone}` : ''}` },
    h('div', { class: 'stat-label' }, label),
    h('div', { class: 'stat-value' }, value),
    sub ? h('div', { class: 'stat-sub' }, sub) : null,
  );
}

let toastEl: HTMLDivElement | null = null;
export function toast(msg: string, kind: 'info' | 'ok' | 'err' | 'warn' = 'info', ms = 3200): void {
  if (!toastEl) {
    toastEl = h('div', { class: 'toast-wrap' }) as HTMLDivElement;
    document.body.append(toastEl);
  }
  const t = h('div', { class: `toast toast-${kind}` }, msg);
  toastEl.append(t);
  setTimeout(() => { t.classList.add('fade'); setTimeout(() => t.remove(), 400); }, ms);
}

/** 简易模态确认/信息框 */
export function modal(title: string, content: Node | string, actions: { label: string; kind?: 'primary' | 'danger'; onClick?: () => void }[]): void {
  const overlay = h('div', { class: 'modal-overlay' });
  const close = () => overlay.remove();
  const box = h('div', { class: 'modal' },
    h('div', { class: 'modal-title' }, title),
    h('div', { class: 'modal-body' }, content instanceof Node ? content : document.createTextNode(content)),
    h('div', { class: 'modal-actions' },
      ...actions.map((a) => button(a.label, () => { a.onClick?.(); close(); }, a.kind ?? 'ghost')),
      button('关闭', close),
    ),
  );
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.append(box);
  document.body.append(overlay);
}

export function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(0)} ms`;
}
