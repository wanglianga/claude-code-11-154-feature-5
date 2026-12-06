// IndexedDB 持久化：保存场景与所选像素，重新打开后可重新绘制与解释。

import type { SavedScene, Scene } from './types';

const DB_NAME = 'cpu-raster-lab';
const DB_VERSION = 1;
const STORE = 'saved-scenes';

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = run(t.objectStore(STORE));
        req.onsuccess = () => {
          t.oncomplete = () => {
            db.close();
            resolve(req.result);
          };
        };
        req.onerror = () => {
          db.close();
          reject(req.error);
        };
      }),
  );
}

export async function saveSceneRecord(record: SavedScene): Promise<void> {
  await tx('readwrite', (s) => s.put(structuredClone(record)));
}

export async function listSavedScenes(): Promise<SavedScene[]> {
  const all = await tx<SavedScene[]>('readonly', (s) => s.getAll() as IDBRequest<SavedScene[]>);
  return all.sort((a, b) => b.savedAt - a.savedAt);
}

export async function loadSavedScene(id: string): Promise<SavedScene | undefined> {
  return tx<SavedScene | undefined>('readonly', (s) => s.get(id) as IDBRequest<SavedScene | undefined>);
}

export async function deleteSavedScene(id: string): Promise<void> {
  await tx('readwrite', (s) => s.delete(id));
}

/** 场景结构自检（恢复时用） */
export function isValidScene(x: unknown): x is Scene {
  const s = x as Scene;
  return (
    !!s &&
    Array.isArray(s.meshes) &&
    !!s.camera &&
    typeof s.resolution === 'number' &&
    s.meshes.every(
      (m) =>
        Array.isArray(m.vertices) &&
        Array.isArray(m.indices) &&
        m.indices.length % 3 === 0 &&
        Array.isArray(m.modelMatrix) &&
        m.modelMatrix.length === 16,
    )
  );
}
