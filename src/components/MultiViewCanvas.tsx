import React, { useEffect, useRef } from 'react';
import type { MultiViewFrameResult } from '../raster/types';
import type { QuiltLayout } from '../raster/display';
import { multiViewColorToImageData, multiViewDepthToImageData } from '../raster/display';

interface Props {
  frame: MultiViewFrameResult | null;
  layout: QuiltLayout | null;
  showDepth: boolean;
  selected: { viewIndex: number; px: number; py: number } | null;
  stale: boolean;
  onPick: (displayX: number, displayYTop: number) => void;
}

/**
 * 多视图 quilt 画布：只承载各眼自有光栅缓冲搬运合成的 ImageData。
 * 点击把显示坐标（左上原点）回传，由父组件反解眼号与眼内像素。
 * 叠加网格线与视图号，排列方式不改变任何相机定义。
 */
export function MultiViewCanvas({ frame, layout, showDepth, selected, stale, onPick }: Props): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !frame || !layout) return;
    const ctx = canvas.getContext('2d')!;
    const img = showDepth
      ? multiViewDepthToImageData(frame, layout)
      : multiViewColorToImageData(frame, layout);
    ctx.putImageData(img, 0, 0);
    // 眼格分界线与视图号
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    const s = layout.eyeSize;
    for (let c = 0; c <= layout.cols; c++) {
      ctx.beginPath();
      ctx.moveTo(c * s + 0.5, 0);
      ctx.lineTo(c * s + 0.5, layout.height);
      ctx.stroke();
    }
    for (let r = 0; r <= layout.rows; r++) {
      ctx.beginPath();
      ctx.moveTo(0, r * s + 0.5);
      ctx.lineTo(layout.width, r * s + 0.5);
      ctx.stroke();
    }
    ctx.font = '12px monospace';
    ctx.fillStyle = 'rgba(255,221,85,0.95)';
    for (const cell of layout.cells) {
      ctx.fillText(`#${cell.viewIndex}`, cell.col * s + 4, cell.row * s + 14);
    }
  }, [frame, layout, showDepth]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current;
    if (!canvas || !frame || !layout) return;
    const rect = canvas.getBoundingClientRect();
    const dx = Math.floor(((e.clientX - rect.left) / rect.width) * layout.width);
    const dy = Math.floor(((e.clientY - rect.top) / rect.height) * layout.height);
    onPick(dx, dy);
  };

  const marker =
    selected && layout
      ? {
          left: (((selected.viewIndex % layout.cols) * layout.eyeSize + selected.px + 0.5) / layout.width) * 100,
          top:
            ((Math.floor(selected.viewIndex / layout.cols) * layout.eyeSize +
              (layout.eyeSize - 0.5 - selected.py)) /
              layout.height) *
            100,
        }
      : null;

  return (
    <div className="canvas-wrap">
      <div className="canvas-frame-bar">
        {frame && layout ? (
          <span>
            多视图帧 <b>#{frame.frameId}</b> · {frame.viewCount} 眼 · 每眼 {frame.eyeWidth}×{frame.eyeHeight} ·
            quilt {layout.cols}×{layout.rows}（整图 {layout.width}×{layout.height}）
          </span>
        ) : (
          <span>尚未渲染多视图</span>
        )}
        {stale && <span className="stale-badge">有未渲染修改</span>}
      </div>
      <div className="canvas-stage">
        <div className="canvas-box">
          <canvas
            ref={canvasRef}
            className="quilt"
            width={layout?.width ?? 256}
            height={layout?.height ?? 256}
            onClick={handleClick}
          />
          {marker && (
            <div
              className="pixel-marker"
              style={{ left: `${marker.left}%`, top: `${marker.top}%` }}
              title={`眼 ${selected!.viewIndex} 内像素 (${selected!.px}, ${selected!.py})`}
            />
          )}
        </div>
      </div>
      <p className="canvas-hint">
        点击任一眼格选取像素：可反查到眼号、眼内像素、世界射线与原面。quilt 仅按视图号搬运像素，不改变相机。
      </p>
    </div>
  );
}
