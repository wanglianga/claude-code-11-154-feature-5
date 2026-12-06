import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CanvasView } from './components/CanvasView';
import { SceneEditor } from './components/SceneEditor';
import { PixelInspector } from './components/PixelInspector';
import { StatsPanel } from './components/StatsPanel';
import { BenchmarkPanel } from './components/BenchmarkPanel';
import { StoragePanel } from './components/StoragePanel';
import { MultiViewCanvas } from './components/MultiViewCanvas';
import { MultiViewPanel } from './components/MultiViewPanel';
import { MultiViewInspector } from './components/MultiViewInspector';
import { renderFrame, inspectPixel, renderMultiView, type RenderOutput } from './raster/rasterizer';
import {
  buildDefaultScene,
  buildNearClipScene,
  buildOverlapScene,
  buildScatteredScene,
} from './raster/scenes';
import {
  buildEyeCameras,
  buildMultiViewScene,
  defaultRig,
  validateRig,
  type EyeCamera,
  type MultiViewRig,
} from './raster/multiview';
import {
  exportMultiViewMatrices,
  exportMultiViewPng,
  locateQuiltPixel,
  quiltLayout,
  type QuiltLayout,
} from './raster/display';
import { runValidations, type ValidationCase } from './raster/validation';
import { exportColorPng, exportDepthBin, exportDepthCsv, exportDepthPng } from './raster/display';
import { isValidScene, listSavedScenes } from './raster/storage';
import type { MultiViewFrameResult, SavedScene, Scene, TraversalStrategy } from './raster/types';

type Tab = 'edit' | 'inspect' | 'stats' | 'validate' | 'storage';
type Mode = 'single' | 'multi';
const EYE_TILE = 256;

export default function App(): React.ReactElement {
  const [scene, setScene] = useState<Scene>(() => buildDefaultScene());
  const [strategy, setStrategy] = useState<TraversalStrategy>('direct-bbox');
  const [showDepth, setShowDepth] = useState(false);
  const [frame, setFrame] = useState<RenderOutput | null>(null);
  const [selectedPixel, setSelectedPixel] = useState<{ x: number; y: number } | null>(null);
  const [stale, setStale] = useState(false);
  const [tab, setTab] = useState<Tab>('edit');
  const [autoRender, setAutoRender] = useState(false);
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
  const [validations, setValidations] = useState<ValidationCase[] | []>([]);
  const [selectedMeshId, setSelectedMeshId] = useState<string>('');
  const frameSeq = useRef(0);
  const autoTimer = useRef<number | null>(null);

  // 多视图台状态
  const [mode, setMode] = useState<Mode>('single');
  const [rig, setRig] = useState<MultiViewRig>(() => defaultRig());
  const [multiScene, setMultiScene] = useState<Scene | null>(null);
  const [eyeCams, setEyeCams] = useState<EyeCamera[]>([]);
  const [multiFrame, setMultiFrame] = useState<MultiViewFrameResult | null>(null);
  const [quiltCols, setQuiltCols] = useState<number>(2);
  const [multiSelected, setMultiSelected] = useState<{ viewIndex: number; px: number; py: number } | null>(null);
  const [multiStale, setMultiStale] = useState(false);
  const [multiTab, setMultiTab] = useState<'rig' | 'inspect'>('rig');

  const rigError = validateRig(rig);
  const currentLayout: QuiltLayout | null = multiFrame
    ? quiltLayout(multiFrame.viewCount, EYE_TILE, quiltCols)
    : null;

  const notify = (msg: string, ok = true): void => {
    setToast({ msg, ok });
    window.setTimeout(() => setToast(null), 3200);
  };

  const cameraValid = scene.camera.near > 0 && scene.camera.far > scene.camera.near;

  // 重新打开页面时自动恢复最近保存的场景（含所选像素）并立即重绘
  useEffect(() => {
    let cancelled = false;
    listSavedScenes()
      .then((items) => {
        const rec = items[0];
        if (cancelled || !rec || !isValidScene(rec.scene)) return;
        setScene(rec.scene);
        setSelectedPixel(rec.selectedPixel ?? null);
        frameSeq.current += 1;
        setFrame(renderFrame(rec.scene, strategy, frameSeq.current));
        setStale(false);
        notify(`已自动恢复最近保存的场景「${rec.name}」并按帧 #${frameSeq.current} 重绘`, true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // 仅挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doRender = (nextScene: Scene, nextStrategy: TraversalStrategy): void => {
    if (!(nextScene.camera.near > 0 && nextScene.camera.far > nextScene.camera.near)) {
      notify('相机近远参数非法（要求 0 < n < f），已拒绝渲染', false);
      return;
    }
    frameSeq.current += 1;
    const f = renderFrame(nextScene, nextStrategy, frameSeq.current);
    setFrame(f);
    setStale(false);
  };

  const updateScene = (next: Scene): void => {
    setScene(next);
    setStale(true);
    if (autoRender) {
      if (autoTimer.current) window.clearTimeout(autoTimer.current);
      autoTimer.current = window.setTimeout(() => doRender(next, strategy), 180);
    }
  };

  const changeStrategy = (s: TraversalStrategy): void => {
    setStrategy(s);
    if (frame) doRender(scene, s); // 同场景同相机，仅换遍历策略
  };

  const traces = useMemo(
    () => (frame && selectedPixel ? inspectPixel(frame, selectedPixel.x, selectedPixel.y) : []),
    [frame, selectedPixel],
  );

  const loadPreset = (builder: () => Scene): void => {
    const s = builder();
    setScene(s);
    setSelectedPixel(null);
    setStale(true);
    if (autoRender) doRender(s, strategy);
  };

  const restore = (rec: SavedScene): void => {
    setScene(rec.scene);
    setSelectedPixel(rec.selectedPixel ?? null);
    setStale(true);
    doRender(rec.scene, strategy);
    setTab('inspect');
  };

  const nudgeEye = (axis: 0 | 1 | 2, delta: number): void => {
    const eye: [number, number, number] = [...scene.camera.eye];
    eye[axis] += delta;
    updateScene({ ...scene, camera: { ...scene.camera, eye } });
  };

  // ---- 多视图台 ----
  const renderMulti = (): void => {
    if (rigError) {
      notify(`多视图台参数非法：${rigError}`, false);
      return;
    }
    // 场景物体深度按 d/n 摆放，参数变化后重建（仅几十个顶点，开销可忽略；重的是渲染本身）
    const cams = buildEyeCameras(rig);
    const s: Scene = { ...buildMultiViewScene(rig), resolution: EYE_TILE };
    setMultiScene(s);
    setEyeCams(cams);
    frameSeq.current += 1;
    const f = renderMultiView(s, cams, strategy, frameSeq.current);
    setMultiFrame(f);
    setMultiStale(false);
  };

  const changeRig = (next: MultiViewRig): void => {
    setRig(next);
    setMultiStale(true);
  };

  const onMultiPick = (dx: number, dyTop: number): void => {
    if (!currentLayout) return;
    const located = locateQuiltPixel(currentLayout, dx, dyTop);
    if (!located) return;
    setMultiSelected(located);
  };

  const multiEyesForExport = useMemo(
    () => (rigError ? [] : buildEyeCameras(rig)),
    [rig, rigError],
  );

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>三维光栅实验台{mode === 'multi' ? ' · 平行轴多视图' : ''}</h1>
          <span className="subtitle">纯 CPU 管线 · 齐次裁剪 → 透视除法 → 边函数光栅 · Canvas ImageData · IndexedDB</span>
        </div>
        <div className="topbar-actions">
          <div className="mode-switch">
            <button className={mode === 'single' ? 'chip active' : 'chip'} onClick={() => setMode('single')}>单视图</button>
            <button className={mode === 'multi' ? 'chip active' : 'chip'} onClick={() => setMode('multi')}>多视图台</button>
          </div>
          {(['direct-bbox', 'tiled-bin'] as TraversalStrategy[]).map((s) => (
            <button key={s} className={strategy === s ? 'chip active' : 'chip'} onClick={() => changeStrategy(s)}>
              {s === 'direct-bbox' ? '逐面直接扫框' : '固定屏块分箱'}
            </button>
          ))}
          <label className="check">
            <input type="checkbox" checked={showDepth} onChange={(e) => setShowDepth(e.target.checked)} />
            显示深度图
          </label>
          {mode === 'single' && (
            <label className="check">
              <input type="checkbox" checked={autoRender} onChange={(e) => setAutoRender(e.target.checked)} />
              自动渲染
            </label>
          )}
          {mode === 'single' ? (
            <button className="primary" onClick={() => doRender(scene, strategy)} disabled={!cameraValid}>
              渲染一帧
            </button>
          ) : (
            <button className="primary" onClick={renderMulti} disabled={!!rigError}>
              渲染多视图
            </button>
          )}
        </div>
      </header>

      {mode === 'single' ? (
        <div className="main">
          <div className="left-pane">
            <div className="preset-row">
              <button onClick={() => loadPreset(buildDefaultScene)}>彩色立方体</button>
              <button onClick={() => loadPreset(buildScatteredScene)}>1000 分散小面</button>
              <button onClick={() => loadPreset(buildOverlapScene)}>1000 斜细长面+重叠</button>
              <button onClick={() => loadPreset(buildNearClipScene)}>穿越近面</button>
            </div>
            <CanvasView
              frame={frame}
              showDepth={showDepth}
              selectedPixel={selectedPixel}
              stale={stale}
              onPick={(x, y) => {
                setSelectedPixel({ x, y });
                setTab('inspect');
              }}
            />
            <div className="camera-nudge">
              <span>移动相机 eye：</span>
              {([0, 1, 2] as const).map((axis) => (
                <React.Fragment key={axis}>
                  <button onClick={() => nudgeEye(axis, -0.2)}>{['−X', '−Y', '−Z'][axis]}</button>
                  <button onClick={() => nudgeEye(axis, 0.2)}>{['+X', '+Y', '+Z'][axis]}</button>
                </React.Fragment>
              ))}
            </div>
            <div className="export-row">
              <button disabled={!frame} onClick={() => frame && exportColorPng(frame)}>导出颜色 PNG</button>
              <button disabled={!frame} onClick={() => frame && exportDepthPng(frame)}>导出深度 PNG</button>
              <button disabled={!frame} onClick={() => frame && exportDepthCsv(frame)}>导出深度 CSV</button>
              <button disabled={!frame} onClick={() => frame && exportDepthBin(frame)}>导出深度+面号 BIN</button>
            </div>
          </div>

          <aside className="right-pane">
            <nav className="tabs">
              {([
                ['edit', '场景编辑'],
                ['inspect', '像素追踪'],
                ['stats', '帧统计/基准'],
                ['validate', '内置验证'],
                ['storage', '保存/恢复'],
              ] as Array<[Tab, string]>).map(([key, label]) => (
                <button key={key} className={tab === key ? 'active' : ''} onClick={() => setTab(key)}>
                  {label}
                </button>
              ))}
            </nav>
            <div className="tab-body">
              {tab === 'edit' && (
                <SceneEditor
                  scene={scene}
                  selectedMesh={selectedMeshId || scene.meshes[0]?.id || ''}
                  onSelectMesh={setSelectedMeshId}
                  onSceneChange={updateScene}
                />
              )}
              {tab === 'inspect' && (
                <PixelInspector pixel={selectedPixel} traces={traces}
                  frameId={frame?.frameId ?? 0} stale={stale} />
              )}
              {tab === 'stats' && (
                <>
                  <StatsPanel frame={frame} />
                  <BenchmarkPanel />
                </>
              )}
              {tab === 'validate' && (
                <div className="validate">
                  <button className="primary" onClick={() => setValidations(runValidations())}>
                    运行内置数值验证
                  </button>
                  <ul className="validation-list">
                    {validations.map((v) => (
                      <li key={v.name} className={v.pass ? 'pass' : 'fail'}>
                        <b>{v.pass ? '✓' : '✗'} {v.name}</b>
                        <span className="muted">{v.detail}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {tab === 'storage' && (
                <StoragePanel scene={scene} frameId={frame?.frameId ?? 0}
                  selectedPixel={selectedPixel} onRestore={restore} notify={notify} />
              )}
            </div>
          </aside>
        </div>
      ) : (
        <div className="main">
          <div className="left-pane">
            <MultiViewCanvas
              frame={multiFrame}
              layout={currentLayout}
              showDepth={showDepth}
              selected={multiSelected}
              stale={multiStale}
              onPick={(dx, dy) => {
                onMultiPick(dx, dy);
                setMultiTab('inspect');
              }}
            />
            <div className="export-row">
              <button disabled={!multiFrame} onClick={() => multiFrame && currentLayout && exportMultiViewPng(multiFrame, currentLayout, false)}>
                导出 quilt 颜色 PNG
              </button>
              <button disabled={!multiFrame} onClick={() => multiFrame && currentLayout && exportMultiViewPng(multiFrame, currentLayout, true)}>
                导出 quilt 深度 PNG
              </button>
              <button
                disabled={!multiFrame || eyeCams.length === 0}
                onClick={() => multiFrame && currentLayout && exportMultiViewMatrices(rig, eyeCams, currentLayout, multiFrame.frameId)}
              >
                导出每眼矩阵+窗 JSON
              </button>
            </div>
          </div>

          <aside className="right-pane">
            <nav className="tabs">
              <button className={multiTab === 'rig' ? 'active' : ''} onClick={() => setMultiTab('rig')}>多视图台/记账</button>
              <button className={multiTab === 'inspect' ? 'active' : ''} onClick={() => setMultiTab('inspect')}>眼像素追查</button>
            </nav>
            <div className="tab-body">
              {multiTab === 'rig' && (
                <MultiViewPanel
                  rig={rig}
                  quiltCols={quiltCols}
                  onRigChange={changeRig}
                  onQuiltColsChange={setQuiltCols}
                  onRender={renderMulti}
                  onExportPng={(depth) => multiFrame && currentLayout && exportMultiViewPng(multiFrame, currentLayout, depth)}
                  onExportMatrices={() => multiFrame && currentLayout && exportMultiViewMatrices(rig, eyeCams, currentLayout, multiFrame.frameId)}
                  canRender={!rigError}
                />
              )}
              {multiTab === 'inspect' && (
                <MultiViewInspector
                  scene={multiScene ?? buildMultiViewScene(rig)}
                  rig={rig}
                  frame={multiFrame}
                  eyes={eyeCams.length ? eyeCams : multiEyesForExport}
                  selected={multiSelected}
                  stale={multiStale}
                />
              )}
            </div>
          </aside>
        </div>
      )}

      {toast && <div className={`toast ${toast.ok ? 'ok' : 'err'}`}>{toast.msg}</div>}
    </div>
  );
}
