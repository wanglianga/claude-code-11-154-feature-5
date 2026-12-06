import React, { useMemo } from 'react';
import type { MultiViewFrameResult } from '../raster/types';
import type { EyeCamera, MultiViewRig } from '../raster/multiview';
import {
  pixelToWorldRay,
  pointStatusAcrossEyes,
  projectWorldPoint,
} from '../raster/multiview';
import { inspectPixel, reconstructWorldPoint } from '../raster/rasterizer';
import type { Scene } from '../raster/types';

interface Props {
  scene: Scene;
  rig: MultiViewRig;
  frame: MultiViewFrameResult | null;
  eyes: EyeCamera[];
  selected: { viewIndex: number; px: number; py: number } | null;
  stale: boolean;
}

const fmt = (v: number): string => (Number.isNaN(v) ? 'NaN' : v.toPrecision(6));
const fmtV = (v: number[]): string => `[${v.map((x) => x.toPrecision(5)).join(', ')}]`;

export function MultiViewInspector({ scene, rig, frame, eyes, selected, stale }: Props): React.ReactElement {
  const data = useMemo(() => {
    if (!frame || !selected) return null;
    const eyeResult = frame.eyes[selected.viewIndex];
    const eyeCam = eyes[selected.viewIndex];
    if (!eyeResult || !eyeCam) return null;
    const ray = pixelToWorldRay(eyeCam, selected.px, selected.py, frame.eyeWidth, frame.eyeHeight);
    const traces = inspectPixel(eyeResult, selected.px, selected.py);
    const winner = traces.find((t) => t.wroteDepth) ?? null;
    const worldPoint = winner
      ? reconstructWorldPoint(scene, eyeResult, winner.faceId, winner.clipPiece, winner.lambda)
      : null;
    const cross = worldPoint ? pointStatusAcrossEyes(frame.eyes, eyes, worldPoint) : [];
    return { eyeResult, eyeCam, ray, traces, winner, worldPoint, cross };
  }, [frame, eyes, selected, scene]);

  if (!selected) {
    return <div className="inspector-empty">在 quilt 上任一眼格点击像素，查看眼号、世界射线、原面与跨眼遮挡。</div>;
  }
  if (!frame || !data) {
    return <div className="inspector-empty">尚未渲染多视图。</div>;
  }

  return (
    <div className="inspector">
      <div className={`inspector-head${stale ? ' stale' : ''}`}>
        <div>
          眼 <b>#{selected.viewIndex}</b>（共 {frame.viewCount} 眼）· 眼内像素{' '}
          <b>({selected.px}, {selected.py})</b>（左下原点）· 帧 <b>#{frame.frameId}</b>
        </div>
        <div className="muted small">
          眼位 {fmtV(data.eyeCam.eye)} · 近面窗 L{data.eyeCam.window.left.toFixed(3)} R{data.eyeCam.window.right.toFixed(3)}
          {' '}B{data.eyeCam.window.bottom.toFixed(3)} T{data.eyeCam.window.top.toFixed(3)}
        </div>
        {stale && <div className="warn">参数已改未重渲染：以下解释属于旧帧 #{frame.frameId}</div>}
      </div>

      <div className="trace-card">
        <b>世界射线（由该眼视图矩阵与近面窗反算）</b>
        <dl className="trace-grid">
          <dt>起点（眼位）</dt><dd>{fmtV(data.ray.eye)}</dd>
          <dt>单位方向</dt><dd>{fmtV(data.ray.dir)}</dd>
          <dt>近面窗世界点</dt><dd>{fmtV(data.ray.nearPoint)}</dd>
        </dl>
      </div>

      {data.winner && data.worldPoint ? (
        <div className="trace-card winner">
          <b>胜出原面：faceId {data.winner.faceId}（{data.winner.meshId}）· 裁剪片 #{data.winner.clipPiece}</b>
          <dl className="trace-grid">
            <dt>屏幕重心 λ</dt><dd>{fmtV(data.winner.lambda)}</dd>
            <dt>裁剪顶点 w</dt><dd>{fmtV(data.winner.w)}</dd>
            <dt>深度 [0,1]</dt><dd>{fmt(data.winner.depth)}</dd>
            <dt>重建世界点</dt><dd>{fmtV(data.worldPoint)}</dd>
          </dl>
        </div>
      ) : (
        <div className="trace-card outside">该像素为背景，没有胜出面；仍可沿世界射线取点。</div>
      )}

      {data.worldPoint && (
        <div className="trace-card">
          <b>同一世界点在各眼的状态（不强行画被挡点）</b>
          <table className="bench-table">
            <thead>
              <tr><th>眼</th><th>状态</th><th>眼内像素</th><th>自身深度</th><th>挡它的面</th></tr>
            </thead>
            <tbody>
              {data.cross.map((s) => (
                <tr key={s.viewIndex} className={s.status === 'occluded' ? 'mv-occluded' : s.status === 'offscreen' ? 'mv-offscreen' : 'mv-visible'}>
                  <td>#{s.viewIndex} ({s.eye[0].toFixed(2)})</td>
                  <td>{s.status === 'visible' ? '可见' : s.status === 'occluded' ? '被遮挡' : '出屏'}</td>
                  <td>{s.pixel ? `(${s.pixel.x},${s.pixel.y})` : '—'}</td>
                  <td>{fmt(s.ownDepth)}</td>
                  <td>{s.winnerFaceId !== null ? `面 ${s.winnerFaceId} / ${s.winnerMeshId}` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            判定只读各眼独立渲染好的深度/面号缓冲：点比该像素现有面远即“被遮挡”，投出视锥即“出屏”，
            被挡点不会被画到任何视图里。
          </p>
        </div>
      )}

      <div className="trace-card">
        <b>该像素全部候选样本（{data.traces.length}）</b>
        {data.traces.slice(0, 30).map((t) => (
          <div key={`${t.faceId}-${t.clipPiece}`} className={`trace-card${t.wroteDepth ? ' winner' : ''}${!t.covered ? ' outside' : ''}`}>
            <div className="trace-title">
              <span className="face-chip">面 {t.faceId}</span>
              <span className="piece-chip">片 #{t.clipPiece}</span>
              <span className="mesh-chip">{t.meshId}</span>
              {t.wroteDepth && <span className="status win">写入</span>}
              {!t.covered && <span className="status out">未覆盖</span>}
              {t.covered && !t.wroteDepth && <span className="status lose">遮挡/同深</span>}
            </div>
            <dl className="trace-grid">
              <dt>λ</dt><dd>{fmtV(t.lambda)}</dd>
              <dt>深度</dt><dd>{fmt(t.depth)}</dd>
            </dl>
          </div>
        ))}
      </div>

      <div className="trace-card">
        <b>会合核验（当前台参数，纯投影公式）</b>
        <ConvergenceMini rig={rig} eyes={eyes} />
      </div>
    </div>
  );
}

function ConvergenceMini({ rig, eyes }: { rig: MultiViewRig; eyes: EyeCamera[] }): React.ReactElement {
  if (eyes.length < 2) return <span className="muted small">单眼无立体视差可比。</span>;
  const d = rig.convergenceDistance;
  const rows = [-d, -d / 2, -2 * d].map((z) => {
    const a = projectWorldPoint(eyes[0], [0, 0, z], 256);
    const b = projectWorldPoint(eyes[eyes.length - 1], [0, 0, z], 256);
    return { z, xa: a.ndc[0], xb: b.ndc[0], parallax: b.ndc[0] - a.ndc[0] };
  });
  return (
    <table className="bench-table">
      <thead><tr><th>世界 z</th><th>首眼 NDCx</th><th>末眼 NDCx</th><th>视差</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.z}><td>{r.z}</td><td>{r.xa.toPrecision(5)}</td><td>{r.xb.toPrecision(5)}</td><td>{r.parallax.toPrecision(5)}</td></tr>
        ))}
      </tbody>
    </table>
  );
}
