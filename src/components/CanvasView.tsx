import React, { useEffect, useRef } from 'react';
import type { FrameResult } from '../raster/types';
import { depthToImageData, frameToImageData } from '../raster/display';

interface Props {
  frame: FrameResult | null;
  showDepth: boolean;
  selectedPixel: { x: number; y: number } | null;
  stale: boolean;
  onPick: (x: number, y: number) => void;
}

/**
 * 画布仅承载我们自己管线生成的 ImageData；点击像素回传左下原点坐标。
 */
export function CanvasView({ frame, showDepth, selectedPixel, stale, onPick }: Props): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !frame) return;
    const ctx = canvas.getContext('2d')!;
    const img = showDepth ? depthToImageData(frame) : frameToImageData(frame);
    ctx.putImageData(img, 0, 0);
  }, [frame, showDepth]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current;
    if (!canvas || !frame) return;
    const rect = canvas.getBoundingClientRect();
    const cx = Math.floor(((e.clientX - rect.left) / rect.width) * frame.width);
    const cyTop = Math.floor(((e.clientY - rect.top) / rect.height) * frame.height);
    onPick(cx, frame.height - 1 - cyTop); // 转左下原点
  };

  const marker = selectedPixel && frame
    ? {
        left: ((selectedPixel.x + 0.5) / frame.width) * 100,
        top: ((frame.height - 0.5 - selectedPixel.y) / frame.height) * 100,
      }
    : null;

  return (
    <div className="canvas-wrap">
      <div className="canvas-frame-bar">
        {frame ? (
          <span>
            帧 <b>#{frame.frameId}</b> · {frame.strategy === 'direct-bbox' ? '逐面直接扫框' : '固定屏块分箱'} ·{' '}
            {frame.width}×{frame.height}
          </span>
        ) : (
          <span>尚未渲染</span>
        )}
        {stale && <span className="stale-badge">有未渲染修改（像素解释仍指旧帧）</span>}
      </div>
      <div className="canvas-stage">
        <div className="canvas-box">
          <canvas
            ref={canvasRef}
            width={frame?.width ?? 1024}
            height={frame?.height ?? 1024}
            onClick={handleClick}
          />
          {marker && (
            <div
              className="pixel-marker"
              style={{ left: `${marker.left}%`, top: `${marker.top}%` }}
              title={`像素 (${selectedPixel!.x}, ${selectedPixel!.y})，左下原点`}
            />
          )}
        </div>
      </div>
      <p className="canvas-hint">
        点击画面选取像素（坐标以左下为原点）。画面为自有 CPU 光栅缓冲经线性→sRGB 编码得到，非 WebGL 渲染。
      </p>
    </div>
  );
}
