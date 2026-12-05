/** IndexedDB 封装: 面板/缺陷模板/缺陷集/评估记录/键值设置 全部持久化 */
import type { PanelConfig, DefectTemplate, DefectSet, EvalRunRecord, KvRecord } from './core/types';
import { defaultPanels, defaultDefectTemplates } from './core/defaults';
import { generateDefectSet } from './core/generator';

const DB_NAME = 'oled-mura-sim-db';
const DB_VERSION = 1;
export const STORES = ['panels', 'templates', 'sets', 'runs', 'kv'] as const;
export type StoreName = (typeof STORES)[number];

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (!db.objectStoreNames.contains(s)) {
          db.createObjectStore(s, s === 'kv' ? { keyPath: 'key' } : { keyPath: 'id' });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = fn(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

export const idb = {
  getAll<T>(store: StoreName): Promise<T[]> {
    return tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
  },
  get<T>(store: StoreName, id: string): Promise<T | undefined> {
    return tx<T | undefined>(store, 'readonly', (s) => s.get(id) as IDBRequest<T | undefined>);
  },
  put<T>(store: StoreName, value: T): Promise<IDBValidKey> {
    return tx(store, 'readwrite', (s) => s.put(value as never));
  },
  bulkPut<T>(store: StoreName, values: T[]): Promise<void> {
    return openDb().then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const t = db.transaction(store, 'readwrite');
          const s = t.objectStore(store);
          for (const v of values) s.put(v as never);
          t.oncomplete = () => resolve();
          t.onerror = () => reject(t.error);
        }),
    );
  },
  delete(store: StoreName, id: string): Promise<void> {
    return tx(store, 'readwrite', (s) => s.delete(id) as IDBRequest<undefined>).then(() => undefined);
  },
  async getKv<T>(key: string, fallback: T): Promise<T> {
    const rec = await idb.get<KvRecord>('kv', key);
    return rec ? (rec.value as T) : fallback;
  },
  setKv(key: string, value: unknown): Promise<IDBValidKey> {
    return idb.put('kv', { key, value } satisfies KvRecord);
  },
};

/** 首次启动写入内置面板/模板/演示缺陷集 */
export async function ensureSeed(): Promise<{ panels: PanelConfig[]; templates: DefectTemplate[]; sets: DefectSet[] }> {
  const panels = await idb.getAll<PanelConfig>('panels');
  const templates = await idb.getAll<DefectTemplate>('templates');
  const sets = await idb.getAll<DefectSet>('sets');

  if (panels.length === 0) {
    const dp = defaultPanels();
    await idb.bulkPut('panels', dp);
    const dt = defaultDefectTemplates();
    await idb.bulkPut('templates', dt);
    const demoSet = generateDefectSet(dp[0], dt, 20261206, '内置演示集 · 4K 条状 34 缺陷(带真值)');
    await idb.put('sets', demoSet);
    return { panels: dp, templates: dt, sets: [demoSet] };
  }
  return { panels, templates, sets };
}

export async function saveRunRecord(rec: EvalRunRecord): Promise<void> {
  await idb.put('runs', rec);
}

export async function listRuns(): Promise<EvalRunRecord[]> {
  const runs = await idb.getAll<EvalRunRecord>('runs');
  return runs.sort((a, b) => b.createdAt - a.createdAt);
}
