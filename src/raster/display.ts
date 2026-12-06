// 显示与导出：把自己管线产出的线性 RGB / 深度缓冲编码为 ImageData、PNG 与数值文件。
// PNG 由我们的缓冲数据经 canvas 编码生成，不是屏幕截图。

import type { EyeCamera, MultiViewRig } from './multiview';
import { describeEyes } from './multiview';
import type { FrameResult, MultiViewFrameResult } from './types';

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 线性 RGB（工作空间）→ sRGB 传输曲线，返回 [0,1] */
export function linearToSrgb(c: number): number {
  const v = clamp01(c);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** sRGB [0,1] → 线性 RGB，供颜色选择器写回顶点色 */
export function srgbToLinear(c: number): number {
  const v = clamp01(c);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

export function frameToImageData(frame: FrameResult): ImageData {
  const { width: w, height: h } = frame;
  const img = new ImageData(w, h);
  const src = frame.colorBuffer;
  const dst = img.data;
  for (let i = 0; i < w * h; i++) {
    // ImageData 按行自上而下存储；本管线以左下为原点，需要垂直翻转
    const y = h - 1 - Math.floor(i / w);
    const x = i % w;
    const si = (y * w + x) * 3;
    const di = i * 4;
    dst[di] = Math.round(linearToSrgb(src[si]) * 255);
    dst[di + 1] = Math.round(linearToSrgb(src[si + 1]) * 255);
    dst[di + 2] = Math.round(linearToSrgb(src[si + 2]) * 255);
    dst[di + 3] = 255;
  }
  return img;
}

/** 深度可视化：越近越亮，未写像素（depth=1）为黑；同样做左下→左上翻转 */
export function depthToImageData(frame: FrameResult): ImageData {
  const { width: w, height: h } = frame;
  const img = new ImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const y = h - 1 - Math.floor(i / w);
    const x = i % w;
    const d = frame.depthBuffer[y * w + x];
    const g = d >= 1 ? 0 : Math.round(clamp01(1 - d) * 255);
    const di = i * 4;
    img.data[di] = g;
    img.data[di + 1] = g;
    img.data[di + 2] = g;
    img.data[di + 3] = 255;
  }
  return img;
}

function imageDataToPngBlob(img: ImageData): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 2D 上下文');
  ctx.putImageData(img, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 编码失败'));
    }, 'image/png');
  });
}

/** 导出真实 PNG（来自自有光栅缓冲，非截图） */
export async function exportColorPng(frame: FrameResult): Promise<void> {
  const blob = await imageDataToPngBlob(frameToImageData(frame));
  downloadBlob(blob, `raster-color-frame${frame.frameId}.png`);
}

export async function exportDepthPng(frame: FrameResult): Promise<void> {
  const blob = await imageDataToPngBlob(depthToImageData(frame));
  downloadBlob(blob, `raster-depth-frame${frame.frameId}.png`);
}

/** 深度数值 CSV：每行 width 个 [0,1] 浮点，按自上而下的显示行排列 */
export function exportDepthCsv(frame: FrameResult): void {
  const { width: w, height: h } = frame;
  const lines: string[] = [];
  for (let row = 0; row < h; row++) {
    const y = h - 1 - row; // 显示顺序自上而下
    const vals: string[] = new Array(w);
    for (let x = 0; x < w; x++) vals[x] = frame.depthBuffer[y * w + x].toPrecision(9);
    lines.push(vals.join(','));
  }
  downloadBlob(
    new Blob([lines.join('\n')], { type: 'text/csv' }),
    `raster-depth-frame${frame.frameId}.csv`,
  );
}

/** 深度 + 胜出面号原始数值（Float32 深度 + Int32 面号，自定义简单头） */
export function exportDepthBin(frame: FrameResult): void {
  const n = frame.width * frame.height;
  const header = new TextEncoder().encode('RASTERDEPTH1'); // 12 字节魔数
  const buf = new ArrayBuffer(header.length + 8 + n * 8);
  const view = new DataView(buf);
  new Uint8Array(buf).set(header, 0);
  view.setInt32(12, frame.width, true);
  view.setInt32(16, frame.height, true);
  for (let i = 0; i < n; i++) {
    view.setFloat32(20 + i * 8, frame.depthBuffer[i], true);
    view.setInt32(20 + i * 8 + 4, frame.faceIdBuffer[i], true);
  }
  downloadBlob(new Blob([buf]), `raster-depth-frame${frame.frameId}.bin`);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- 多视图：并排 / quilt 合成（仅搬运各眼已渲染像素，不改变任何相机定义） ----

export interface QuiltLayout {
  cols: number;
  rows: number;
  /** 每个视图号 -> 网格（列,行）；不足一格的尾格为空 */
  cells: Array<{ viewIndex: number; col: number; row: number }>;
  width: number;
  height: number;
  eyeSize: number;
}

/**
 * 计算 quilt 网格。viewCount=2 且未指定列数时默认左右并排（2×1）；
 * 否则按用户给的列数排，行数向上取整，视图号按行主序（先列后行）入格。
 * 排列方式纯粹是屏幕布局，不影响相机。
 */
export function quiltLayout(viewCount: number, eyeSize: number, requestedCols?: number): QuiltLayout {
  const cols = requestedCols && requestedCols > 0 ? requestedCols : Math.max(1, Math.ceil(Math.sqrt(viewCount)));
  const rows = Math.ceil(viewCount / cols);
  const cells: QuiltLayout['cells'] = [];
  for (let k = 0; k < viewCount; k++) {
    cells.push({ viewIndex: k, col: k % cols, row: Math.floor(k / cols) });
  }
  return { cols, rows, cells, width: cols * eyeSize, height: rows * eyeSize, eyeSize };
}

/** 两眼左右并排的便捷布局 */
export function sideBySideLayout(viewCount: number, eyeSize: number): QuiltLayout {
  return quiltLayout(viewCount, eyeSize, viewCount === 2 ? 2 : Math.ceil(Math.sqrt(viewCount)));
}

/** 把多视图颜色缓冲合成为一张 ImageData（左上原点，逐格做左下→左上翻转） */
export function multiViewColorToImageData(frame: MultiViewFrameResult, layout: QuiltLayout): ImageData {
  const img = new ImageData(layout.width, layout.height);
  const s = frame.eyeWidth;
  for (const cell of layout.cells) {
    const eye = frame.eyes[cell.viewIndex];
    const baseX = cell.col * s;
    const baseYTop = cell.row * s;
    for (let y = 0; y < s; y++) {
      const srcY = s - 1 - y; // 眼缓冲左下原点 -> 显示左上原点
      for (let x = 0; x < s; x++) {
        const si = (srcY * s + x) * 3;
        const di = ((baseYTop + y) * layout.width + (baseX + x)) * 4;
        img.data[di] = Math.round(linearToSrgb(eye.colorBuffer[si]) * 255);
        img.data[di + 1] = Math.round(linearToSrgb(eye.colorBuffer[si + 1]) * 255);
        img.data[di + 2] = Math.round(linearToSrgb(eye.colorBuffer[si + 2]) * 255);
        img.data[di + 3] = 255;
      }
    }
  }
  return img;
}

/** 多视图深度图合成（越近越亮，未写为黑） */
export function multiViewDepthToImageData(frame: MultiViewFrameResult, layout: QuiltLayout): ImageData {
  const img = new ImageData(layout.width, layout.height);
  const s = frame.eyeWidth;
  for (const cell of layout.cells) {
    const eye = frame.eyes[cell.viewIndex];
    const baseX = cell.col * s;
    const baseYTop = cell.row * s;
    for (let y = 0; y < s; y++) {
      const srcY = s - 1 - y;
      for (let x = 0; x < s; x++) {
        const d = eye.depthBuffer[srcY * s + x];
        const g = d >= 1 ? 0 : Math.round(clamp01(1 - d) * 255);
        const di = ((baseYTop + y) * layout.width + (baseX + x)) * 4;
        img.data[di] = g;
        img.data[di + 1] = g;
        img.data[di + 2] = g;
        img.data[di + 3] = 255;
      }
    }
  }
  return img;
}

/**
 * quilt 显示像素（左上原点）反解到眼号与眼内像素（左下原点）。
 * 点在尾行空格上时返回 null。
 */
export function locateQuiltPixel(
  layout: QuiltLayout,
  displayX: number,
  displayYTop: number,
): { viewIndex: number; px: number; py: number } | null {
  const s = layout.eyeSize;
  const col = Math.floor(displayX / s);
  const row = Math.floor(displayYTop / s);
  if (col < 0 || col >= layout.cols || row < 0 || row >= layout.rows) return null;
  const viewIndex = row * layout.cols + col;
  if (viewIndex >= layout.cells.length) return null;
  const px = displayX - col * s;
  const yTopInEye = displayYTop - row * s;
  const py = s - 1 - yTopInEye; // 转回眼内左下原点
  return { viewIndex, px, py };
}

/** 导出 quilt 真实 PNG（来自各眼自有光栅缓冲的搬运，非截图） */
export async function exportMultiViewPng(
  frame: MultiViewFrameResult,
  layout: QuiltLayout,
  depth = false,
): Promise<void> {
  const img = depth ? multiViewDepthToImageData(frame, layout) : multiViewColorToImageData(frame, layout);
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 2D 上下文');
  ctx.putImageData(img, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png');
  });
  downloadBlob(blob, `multiview-${depth ? 'depth' : 'color'}-${frame.viewCount}eyes-frame${frame.frameId}.png`);
}

/**
 * 导出 quilt 重现包：每只眼的视图/投影矩阵（列主序）、近面窗、眼位与台参数。
 * 读者仅凭该 JSON 就能重建 off-axis 视锥并重现实际视图，不依赖屏幕缓存。
 */
export function exportMultiViewMatrices(
  rig: MultiViewRig,
  eyes: EyeCamera[],
  layout: QuiltLayout,
  frameId: number,
): void {
  const payload = {
    format: 'parallel-axis-multiview-v1',
    exportedAt: new Date().toISOString(),
    frameId,
    quilt: { cols: layout.cols, rows: layout.rows, eyeTileSize: layout.eyeSize, order: 'row-major-view-index' },
    ...describeEyes(rig, eyes),
  };
  downloadBlob(
    new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
    `multiview-matrices-${eyes.length}eyes-frame${frameId}.json`,
  );
}
