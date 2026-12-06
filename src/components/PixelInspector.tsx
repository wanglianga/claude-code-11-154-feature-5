import React from 'react';
import type { SampleTrace } from '../raster/types';
import { linearToSrgb } from '../raster/display';

interface Props {
  pixel: { x: number; y: number } | null;
  traces: SampleTrace[];
  frameId: number;
  stale: boolean;
}

function swatch(c: { r: number; g: number; b: number }): string {
  return `rgb(${Math.round(linearToSrgb(c.r) * 255)}, ${Math.round(linearToSrgb(c.g) * 255)}, ${Math.round(linearToSrgb(c.b) * 255)})`;
}

const fmt = (v: number): string => (Number.isNaN(v) ? 'NaN' : v.toPrecision(6));

export function PixelInspector({ pixel, traces, frameId, stale }: Props): React.ReactElement {
  if (!pixel) {
    return <div className="inspector-empty">点击画布选取一个像素，查看该像素上全部候选样本。</div>;
  }
  return (
    <div className="inspector">
      <div className={`inspector-head${stale ? ' stale' : ''}`}>
        <div>
          像素 <b>({pixel.x}, {pixel.y})</b>（左下原点） · 解释帧 <b>#{frameId}</b>
        </div>
        {stale && <div className="warn">场景已修改但未重渲染：以下解释明确属于旧帧 #{frameId}</div>}
      </div>
      {traces.length === 0 && <div className="inspector-empty">该像素不在任何片段包围框内（背景）。</div>}
      {traces.length > 60 && (
        <p className="muted small">该像素候选样本 {traces.length} 条，仅展开前 60 条（胜出样本已置顶）；完整数据可导出 BIN/CSV。</p>
      )}
      <div className="trace-list">
        {traces.slice(0, 60).map((t) => (
          <div
            key={`${t.faceId}-${t.clipPiece}`}
            className={`trace-card${t.wroteDepth ? ' winner' : ''}${!t.covered ? ' outside' : ''}`}
          >
            <div className="trace-title">
              <span className="face-chip">面 {t.faceId}</span>
              <span className="piece-chip">裁剪片 #{t.clipPiece}</span>
              <span className="mesh-chip">{t.meshId}</span>
              {t.wroteDepth && <span className="status win">实际写入深度</span>}
              {!t.covered && <span className="status out">未覆盖（{t.rejectReason}）</span>}
              {t.covered && !t.wroteDepth && (
                <span className="status lose">
                  {t.rejectReason === 'tie-face' ? '同深度负于更小面号' : '被更近面遮挡'}
                </span>
              )}
              <span className="color-swatch" style={{ background: swatch(t.color) }} title="线性 RGB 经 sRGB 编码的色块" />
            </div>
            <dl className="trace-grid">
              <dt>边函数 E0,E1,E2</dt>
              <dd>{t.edgeValues.map((e) => fmt(e)).join(', ')}</dd>
              <dt>屏幕重心 λ</dt>
              <dd>[{t.lambda.map((e) => fmt(e)).join(', ')}]</dd>
              <dt>裁剪顶点 w</dt>
              <dd>[{t.w.map((e) => fmt(e)).join(', ')}]</dd>
              <dt>深度 z/w→[0,1]</dt>
              <dd>{fmt(t.depth)}（越小越近，屏幕线性）</dd>
              <dt>线性 RGB</dt>
              <dd>
                ({fmt(t.color.r)}, {fmt(t.color.g)}, {fmt(t.color.b)})
                <span className="muted"> 透视校正 Σ(λc/w)/Σ(λ/w)</span>
              </dd>
            </dl>
          </div>
        ))}
      </div>
    </div>
  );
}
