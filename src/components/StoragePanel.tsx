import React, { useEffect, useState } from 'react';
import {
  deleteSavedScene,
  listSavedScenes,
  loadSavedScene,
  saveSceneRecord,
  isValidScene,
} from '../raster/storage';
import type { SavedScene, Scene } from '../raster/types';

interface Props {
  scene: Scene;
  frameId: number;
  selectedPixel: { x: number; y: number } | null;
  onRestore: (record: SavedScene) => void;
  notify: (msg: string, ok?: boolean) => void;
}

export function StoragePanel({ scene, frameId, selectedPixel, onRestore, notify }: Props): React.ReactElement {
  const [items, setItems] = useState<SavedScene[]>([]);
  const [name, setName] = React.useState(`场景 ${new Date().toLocaleString()}`);

  const refresh = (): void => {
    listSavedScenes().then(setItems).catch((e) => notify(`读取失败：${String(e)}`, false));
  };
  useEffect(refresh, []);

  const save = async (): Promise<void> => {
    const record: SavedScene = {
      id: `scene-${Date.now()}-${Math.round(performance.now())}`,
      name,
      savedAt: Date.now(),
      scene: structuredClone(scene),
      selectedPixel: selectedPixel ?? undefined,
      frameId,
    };
    try {
      await saveSceneRecord(record);
      refresh();
      notify('场景与所选像素已保存到 IndexedDB', true);
    } catch (e) {
      notify(`保存失败：${String(e)}`, false);
    }
  };

  const restore = async (id: string): Promise<void> => {
    const rec = await loadSavedScene(id);
    if (rec && isValidScene(rec.scene)) {
      onRestore(rec);
      notify(`已恢复「${rec.name}」，将按保存的帧参数重新绘制`, true);
    } else {
      notify('记录结构无效，无法恢复', false);
    }
  };

  return (
    <div className="storage">
      <div className="save-row">
        <input value={name} onChange={(e) => setName(e.target.value)} />
        <button className="primary" onClick={save}>保存场景+所选像素</button>
      </div>
      <p className="muted">持久化于浏览器 IndexedDB（库 {`cpu-raster-lab`}）；重新打开页面后可恢复并重绘。</p>
      <div className="saved-list">
        {items.length === 0 && <div className="inspector-empty">暂无保存记录。</div>}
        {items.map((it) => (
          <div className="saved-item" key={it.id}>
            <div>
              <div>{it.name}</div>
              <div className="muted small">
                {new Date(it.savedAt).toLocaleString()} · 帧 #{it.frameId}
                {it.selectedPixel ? ` · 像素 (${it.selectedPixel.x}, ${it.selectedPixel.y})` : ''}
              </div>
            </div>
            <div className="row-actions">
              <button onClick={() => restore(it.id)}>恢复重绘</button>
              <button onClick={async () => { await deleteSavedScene(it.id); refresh(); }}>删除</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
