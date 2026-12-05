/** 轻量 DOM 构建与表单组件 */
export type ElChild = Node | string | null | false | undefined;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  children: ElChild[] | ElChild = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class' || k === 'className') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'style' && typeof v === 'object') {
      Object.assign(el.style, v as CSSStyleDeclaration);
    } else if (k === 'dataset' && typeof v === 'object') {
      Object.assign(el.dataset, v);
    } else {
      el.setAttribute(k, String(v));
    }
  }
  const kids = Array.isArray(children) ? children : [children];
  for (const c of kids) {
    if (c == null || c === false) continue;
    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function clear(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function mount(root: HTMLElement, node: Node): void {
  clear(root);
  root.appendChild(node);
}

let toastTimer: number | undefined;
export function toast(msg: string, kind: 'info' | 'ok' | 'err' | 'warn' = 'info'): void {
  let host = document.getElementById('toast-host');
  if (!host) {
    host = h('div', { id: 'toast-host' });
    document.body.appendChild(host);
  }
  const t = h('div', { class: `toast toast-${kind}`, text: msg });
  host.appendChild(t);
  setTimeout(() => {
    t.classList.add('toast-out');
    setTimeout(() => t.remove(), 300);
  }, 3200);
  window.clearTimeout(toastTimer);
}

/* ---------------- 表单控件 ---------------- */

export interface SliderOpts {
  label: string;
  value: number;
  min: number; max: number; step?: number;
  unit?: string;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  accent?: string;
}

export function slider(o: SliderOpts): HTMLElement {
  const valText = h('span', { class: 'slider-value' }, o.format ? o.format(o.value) : `${o.value}${o.unit ?? ''}`);
  const input = h('input', {
    type: 'range', min: o.min, max: o.max, step: o.step ?? 1, value: o.value,
    class: 'slider-input',
    oninput: (e: Event) => {
      const v = Number((e.target as HTMLInputElement).value);
      valText.textContent = o.format ? o.format(v) : `${v}${o.unit ?? ''}`;
      o.onChange(v);
    },
  }) as HTMLInputElement;
  return h('label', { class: 'field field-slider' }, [
    h('div', { class: 'field-head' }, [h('span', { class: 'field-label', text: o.label }), valText]),
    input,
  ]);
}

export function selectField<T extends string | number>(
  label: string,
  value: T,
  options: { value: T; label: string }[],
  onChange: (v: T) => void,
): HTMLElement {
  const sel = h('select', {
    class: 'select',
    onchange: (e: Event) => {
      const raw = (e.target as HTMLSelectElement).value;
      const opt = options.find((o) => String(o.value) === raw);
      if (opt) onChange(opt.value);
    },
  }) as HTMLSelectElement;
  for (const o of options) {
    const op = h('option', { value: String(o.value), text: o.label });
    if (String(o.value) === String(value)) op.selected = true;
    sel.appendChild(op);
  }
  return h('label', { class: 'field' }, [h('span', { class: 'field-label', text: label }), sel]);
}

export function numberField(label: string, value: number, onChange: (v: number) => void, opts: { min?: number; max?: number; step?: number; unit?: string } = {}): HTMLElement {
  const input = h('input', {
    type: 'number', class: 'input', value,
    min: opts.min, max: opts.max, step: opts.step ?? 1,
    onchange: (e: Event) => onChange(Number((e.target as HTMLInputElement).value)),
  }) as HTMLInputElement;
  return h('label', { class: 'field' }, [
    h('span', { class: 'field-label', text: label + (opts.unit ? ` (${opts.unit})` : '') }),
    input,
  ]);
}

export function checkboxField(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const cb = h('input', {
    type: 'checkbox', class: 'checkbox', checked,
    onchange: (e: Event) => onChange((e.target as HTMLInputElement).checked),
  }) as HTMLInputElement;
  return h('label', { class: 'field field-check' }, [cb, h('span', { text: label })]);
}

export function btn(label: string, onClick: () => void, kind: string = 'ghost', disabled = false): HTMLButtonElement {
  // kind 可为 'primary'/'ghost'/'danger'/'success' 或组合类名如 'btn-sm ghost'
  const cls = ['btn'];
  for (const k of kind.split(/\s+/).filter(Boolean)) cls.push(k.startsWith('btn-') ? k : `btn-${k}`);
  return h('button', {
    class: cls.join(' '),
    disabled,
    onclick: () => { if (!disabled) onClick(); },
  }, label) as HTMLButtonElement;
}

export function card(title: string | HTMLElement, body: ElChild | ElChild[], extra?: HTMLElement): HTMLElement {
  const head = h('div', { class: 'card-head' }, [
    typeof title === 'string' ? h('h3', { text: title }) : title,
    extra ?? null,
  ]);
  return h('section', { class: 'card' }, [head, h('div', { class: 'card-body' }, Array.isArray(body) ? body : [body])]);
}

export function badge(text: string, tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral' = 'neutral'): HTMLElement {
  return h('span', { class: `badge badge-${tone}`, text });
}

export function table(columns: { key: string; label: string; width?: string; align?: string }[], rows: Record<string, ElChild>[], opts: { maxHeight?: number; rowClass?: (r: Record<string, unknown>, i: number) => string } = {}): HTMLElement {
  const thead = h('thead', {}, [h('tr', {}, columns.map((c) => h('th', { style: c.width ? { width: c.width } : undefined, class: c.align ? `ta-${c.align}` : '' }, c.label)))]);
  const tbody = h('tbody', {}, rows.map((r, i) => h('tr', { class: opts.rowClass ? opts.rowClass(r as never, i) : '' },
    columns.map((c) => h('td', { class: c.align ? `ta-${c.align}` : '' }, r[c.key] ?? '')))));
  const wrap = h('div', { class: 'table-wrap', style: opts.maxHeight ? { maxHeight: `${opts.maxHeight}px` } : undefined }, [h('table', { class: 'data-table' }, [thead, tbody])]);
  return wrap;
}

export function progressBar(p: number, label?: string): HTMLElement {
  const bar = h('div', { class: 'progress-bar' }, [h('div', { class: 'progress-fill', style: { width: `${Math.round(p * 100)}%` } })]);
  return h('div', { class: 'progress-wrap' }, label ? [h('div', { class: 'progress-label', text: label }), bar] : [bar]);
}

/** 内联 SVG 图标(24x24, stroke=currentColor) */
export function icon(name: string, size = 18): HTMLElement {
  const paths: Record<string, string> = {
    panel: '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 21h8M12 18v3"/>',
    defect: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none"/>',
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    detect: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    chart: '<path d="M4 20V4M4 20h16"/><path d="M8 16v-5M12 16V8M16 16v-8"/>',
    play: '<path d="M7 4l13 8-13 8z" fill="currentColor" stroke="none"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    download: '<path d="M12 3v12m0 0 4-4m-4 4-4-4M4 21h16"/>',
    cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
    check: '<path d="m4 12 5 5L20 6"/>',
    warn: '<path d="M12 3 2 21h20zM12 10v5M12 18v.5"/>',
    zoom: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M11 8v6M8 11h6"/>',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.classList.add('icon');
  svg.innerHTML = paths[name] ?? paths.chart;
  return svg as unknown as HTMLElement;
}
