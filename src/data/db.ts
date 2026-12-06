// ============================================================
// IndexedDB 产线数据存储：面板 / 缺陷模板 / 运行记录 / 检测预设
// 零依赖原生封装，首次打开写入内置面板与缺陷库。
// ============================================================
import type { DefectTemplate, PanelSpec, RunRecord } from '../core/types';
import { builtinTemplates } from '../core/generate';
import { DEFAULT_PANEL, DIAMOND_PANEL } from '../core/model';

const DB_NAME = 'oled-mura-sim-db';
const DB_VERSION = 1;

export const STORE = {
  panels: 'panels',
  templates: 'templates',
  runs: 'runs',
  presets: 'presets',
  meta: 'meta',
} as const;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE.panels)) db.createObjectStore(STORE.panels, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.templates)) db.createObjectStore(STORE.templates, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.runs)) {
        const s = db.createObjectStore(STORE.runs, { keyPath: 'id' });
        s.createIndex('createdAt', 'createdAt');
        s.createIndex('kind', 'kind');
      }
      if (!db.objectStoreNames.contains(STORE.presets)) db.createObjectStore(STORE.presets, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(STORE.meta)) db.createObjectStore(STORE.meta, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return openDB().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => resolve(req ? (req.result as T) : (undefined as T));
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export async function idbPut<T>(store: string, value: T): Promise<void> {
  await tx(store, 'readwrite', (s) => { s.put(value as unknown as Record<string, unknown>); });
}

export async function idbGet<T>(store: string, id: string): Promise<T | undefined> {
  return tx<T | undefined>(store, 'readonly', (s) => s.get(id) as IDBRequest<T | undefined>);
}

export async function idbGetAll<T>(store: string): Promise<T[]> {
  return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export async function idbDelete(store: string, id: string): Promise<void> {
  await tx(store, 'readwrite', (s) => { s.delete(id); });
}

export async function idbCount(store: string): Promise<number> {
  return tx<number>(store, 'readonly', (s) => s.count() as IDBRequest<number>);
}

// ---------------- 业务封装 ----------------

export async function listPanels(): Promise<PanelSpec[]> {
  const all = await idbGetAll<PanelSpec>(STORE.panels);
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

export async function savePanel(p: PanelSpec): Promise<void> {
  await idbPut(STORE.panels, p);
}

export async function deletePanel(id: string): Promise<void> {
  await idbDelete(STORE.panels, id);
}

export async function listTemplates(): Promise<DefectTemplate[]> {
  const all = await idbGetAll<DefectTemplate>(STORE.templates);
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

export async function saveTemplate(t: DefectTemplate): Promise<void> {
  await idbPut(STORE.templates, t);
}

export async function deleteTemplate(id: string): Promise<void> {
  await idbDelete(STORE.templates, id);
}

export async function saveRun(r: RunRecord): Promise<void> {
  await idbPut(STORE.runs, r);
}

export async function listRuns(): Promise<RunRecord[]> {
  const all = await idbGetAll<RunRecord>(STORE.runs);
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteRun(id: string): Promise<void> {
  await idbDelete(STORE.runs, id);
}

/** 首次启动写入内置数据；返回是否执行了种子写入 */
export async function seedIfNeeded(): Promise<boolean> {
  const seeded = await idbGet<{ key: string; value: boolean }>(STORE.meta, 'seed-v1');
  if (seeded?.value) return false;
  await savePanel(DEFAULT_PANEL());
  await savePanel(DIAMOND_PANEL());
  for (const t of builtinTemplates()) await saveTemplate(t);
  await idbPut(STORE.meta, { key: 'seed-v1', value: true });
  return true;
}

/** 清空并重新写入内置数据（设置页/统计页“重置演示数据”用） */
export async function reseed(): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction([STORE.panels, STORE.templates, STORE.runs, STORE.presets, STORE.meta], 'readwrite');
    t.objectStore(STORE.panels).clear();
    t.objectStore(STORE.templates).clear();
    t.objectStore(STORE.runs).clear();
    t.objectStore(STORE.presets).clear();
    t.objectStore(STORE.meta).clear();
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
  await seedIfNeeded();
}
