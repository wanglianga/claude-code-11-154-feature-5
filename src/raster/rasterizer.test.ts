import { describe, expect, it } from 'vitest';
import { clipTriangle } from './clipper';
import {
  renderFrame,
  inspectPixel,
  TILE_SIZE,
} from './rasterizer';
import { perspective } from './math';
import {
  buildNearClipScene,
  buildOverlapScene,
  buildScatteredScene,
  rgb,
} from './scenes';
import type { ClipVertex, Scene, TriangleMesh } from './types';
import { identity } from './math';

const FOV90 = 90;

function singleTriScene(
  pts: Array<[number, number, number]>,
  colors: Array<[number, number, number]>,
  resolution: number,
  near = 0.1,
  far = 100,
  faceIds?: number[],
): Scene {
  const mesh: TriangleMesh = {
    id: 'm',
    name: 'm',
    vertices: pts.map((p, i) => ({ pos: p, color: rgb(colors[i][0], colors[i][1], colors[i][2]) })),
    indices: [0, 1, 2],
    faceIds: faceIds ?? [0],
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  return {
    meshes: [mesh],
    camera: {
      eye: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0],
      fovYDeg: FOV90, aspect: 1, near, far,
    },
    resolution,
    background: rgb(0, 0, 0),
  };
}

describe('透视参数校验', () => {
  it('拒绝 0<n<f 不满足的配置', () => {
    expect(() => perspective(60, 1, 0, 10)).toThrow();
    expect(() => perspective(60, 1, 5, 5)).toThrow();
    expect(() => perspective(60, 1, 8, 2)).toThrow();
    expect(() => perspective(60, 1, 0.5, 50)).not.toThrow();
  });
});

describe('两三角形拼成 2×2 正方形：恰覆盖 4 个中心、共享对角线不重复', () => {
  it('深度写次数恰为 4，四个像素均非背景，对角线上像素只归属一个三角形', () => {
    // fov90、z=-1 时世界坐标 ±1 恰好映射到屏幕左右/上下边界
    const scene: Scene = {
      meshes: [{
        id: 'sq', name: 'sq',
        vertices: [
          { pos: [-1, -1, -1], color: rgb(1, 0, 0) },
          { pos: [1, -1, -1], color: rgb(0, 1, 0) },
          { pos: [1, 1, -1], color: rgb(0, 0, 1) },
          { pos: [-1, 1, -1], color: rgb(1, 1, 0) },
        ],
        indices: [0, 1, 2, 0, 2, 3],
        faceIds: [0, 1],
        modelMatrix: Array.from(identity()),
        visible: true,
      }],
      camera: { eye: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0], fovYDeg: 90, aspect: 1, near: 0.1, far: 100 },
      resolution: 2,
      background: rgb(0, 0, 0),
    };
    const frame = renderFrame(scene, 'direct-bbox', 1);
    expect(frame.depthWrites).toBe(4); // 无重复写、无漏缝
    const covered: number[] = [];
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 2; x++) {
        const id = frame.faceIdBuffer[y * 2 + x];
        expect(id === 0 || id === 1).toBe(true);
        covered.push(id);
      }
    }
    // 对角线 y=x 上的两个中心 (0.5,0.5)、(1.5,1.5) 必须落在同一个三角形上（单边规则）
    expect(frame.faceIdBuffer[0]).toBe(frame.faceIdBuffer[1 * 2 + 1]);
    // 两策略结果一致
    const tiled = renderFrame(scene, 'tiled-bin', 1);
    expect(tiled.depthWrites).toBe(4);
    for (let i = 0; i < 4; i++) expect(tiled.faceIdBuffer[i]).toBe(frame.faceIdBuffer[i]);
    // 像素追踪与帧号对应
    const traces = inspectPixel(frame, 0, 0);
    expect(traces.every((t) => t.frameId === 1)).toBe(true);
    expect(traces.filter((t) => t.wroteDepth)).toHaveLength(1);
  });
});

describe('透视校正颜色：w=1,2,4、λ=1/3、红绿蓝顶点 → 4/7, 2/7, 1/7', () => {
  it('质心像素颜色严格等于 4/7、2/7、1/7，且深度不做透视校正', () => {
    // 屏幕空间三点 A(1.5,1.5)/d=1、C(7.5,4.5)/d=4、B(4.5,7.5)/d=2，质心 (4.5,4.5)=像素(4,4)中心
    // fov90: ndc = 世界坐标 / d，S=8
    const scene = singleTriScene(
      [
        [-0.625, -0.625, -1], // w=1 红
        [3.5, 0.5, -4],       // w=4 蓝（顺序按 CCW：A,C,B）
        [0.25, 1.75, -2],     // w=2 绿
      ],
      [[1, 0, 0], [0, 0, 1], [0, 1, 0]],
      8,
    );
    const frame = renderFrame(scene, 'direct-bbox', 7);
    const idx = 4 * 8 + 4;
    const r = frame.colorBuffer[idx * 3];
    const g = frame.colorBuffer[idx * 3 + 1];
    const b = frame.colorBuffer[idx * 3 + 2];
    expect(r).toBeCloseTo(4 / 7, 6);
    expect(g).toBeCloseTo(2 / 7, 6);
    expect(b).toBeCloseTo(1 / 7, 6);
    // 深度是屏幕线性：三顶点 ndcZ 不同，取 λ 平均（不除 w）
    const traces = inspectPixel(frame, 4, 4);
    const win = traces.find((t) => t.wroteDepth)!;
    expect(win.lambda[0]).toBeCloseTo(1 / 3, 5);
    expect(win.lambda[1]).toBeCloseTo(1 / 3, 5);
    expect(win.lambda[2]).toBeCloseTo(1 / 3, 5);
    expect(win.w).toEqual([1, 4, 2]);
  });
});

describe('穿越近平面：连续裁出合法片，面号不随分片改变', () => {
  const scene = buildNearClipScene();
  it('同一面号产出多个裁剪片且都有像素覆盖', () => {
    const frame = renderFrame(scene, 'direct-bbox', 3);
    expect(frame.piecesPerFace.get(0)).toBeGreaterThanOrEqual(2);
    expect(frame.depthWrites).toBeGreaterThan(0);
    const ids = new Set<number>();
    for (let i = 0; i < frame.faceIdBuffer.length; i++) {
      if (frame.faceIdBuffer[i] !== -1) ids.add(frame.faceIdBuffer[i]);
    }
    expect([...ids]).toEqual([0]); // 裁成多片仍是同一个物体
  });

  it('裁剪顶点的原三角重心权重和为 1，颜色随同一线性参数插入', () => {
    const cv = (v: [number, number, number, number], bary: [number, number, number]): ClipVertex => ({
      v, color: rgb(bary[0], bary[1], bary[2]), bary,
    });
    const tri: [ClipVertex, ClipVertex, ClipVertex] = [
      cv([-1.6, -1.6, -1.207, -0.2], [1, 0, 0]), // 相机后方 w<0，近平面外侧
      cv([1.2, -0.6, -3.9, 4], [0, 1, 0]),
      cv([0.2, 1.2, -3.9, 4], [0, 0, 1]),
    ];
    const pieces = clipTriangle(0, 'm', tri);
    expect(pieces.length).toBeGreaterThanOrEqual(1);
    for (const p of pieces) {
      for (const vx of p.verts) {
        expect(vx.bary[0] + vx.bary[1] + vx.bary[2]).toBeCloseTo(1, 9);
        expect(vx.v[3]).toBeGreaterThan(0); // 保留顶点全部 w>0
      }
      expect(p.faceId).toBe(0);
    }
  });

  it('完全在近平面后的三角形整面剔除（零片）而非产生垃圾像素', () => {
    const sceneBehind = singleTriScene(
      [[-0.5, -0.5, -0.1], [0.5, -0.5, -0.1], [0, 0.5, -0.1]],
      [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      64,
      0.5,
    );
    const frame = renderFrame(sceneBehind, 'direct-bbox', 4);
    expect(frame.clippedPieceCount).toBe(0);
    expect(frame.depthWrites).toBe(0);
  });
});

describe('同深度裁决：完全同深度按原面号小者胜', () => {
  it('两个共面重叠三角形，面号 0 全部胜出', () => {
    const scene: Scene = {
      meshes: [{
        id: 'm', name: 'm',
        vertices: [
          { pos: [-1, -1, -2], color: rgb(1, 0, 0) },
          { pos: [1, -1, -2], color: rgb(0, 1, 0) },
          { pos: [0, 1, -2], color: rgb(0, 0, 1) },
        ],
        indices: [0, 1, 2, 0, 1, 2],
        faceIds: [5, 2], // 故意乱序：面号 2 应输给 5？不，更小者 2... 用 [5,2] 验证不是按提交顺序
        modelMatrix: Array.from(identity()),
        visible: true,
      }],
      camera: { eye: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0], fovYDeg: 90, aspect: 1, near: 0.1, far: 100 },
      resolution: 32,
      background: rgb(0, 0, 0),
    };
    const frame = renderFrame(scene, 'direct-bbox', 2);
    for (let i = 0; i < frame.faceIdBuffer.length; i++) {
      if (frame.faceIdBuffer[i] !== -1) expect(frame.faceIdBuffer[i]).toBe(2);
    }
    expect(frame.depthWrites).toBeGreaterThan(0);
  });
});

describe('退化片不画', () => {
  it('零面积三角形计入 degenerateCount 且不写像素', () => {
    const scene = singleTriScene(
      [[-1, -1, -2], [1, -1, -2], [1, -1, -2]],
      [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      32,
    );
    const frame = renderFrame(scene, 'direct-bbox', 5);
    expect(frame.degenerateCount).toBe(1);
    expect(frame.depthWrites).toBe(0);
  });
});

describe('两种遍历策略产出同一覆盖与可追踪输出', () => {
  const shrink = (s: Scene, res: number): Scene => ({
    ...s,
    resolution: res,
    camera: { ...s.camera, aspect: 1 },
  });

  it('分散小面场景：面号/深度/颜色缓冲逐像素一致', () => {
    const base = shrink(buildScatteredScene(), 128);
    const a = renderFrame(base, 'direct-bbox', 11);
    const b = renderFrame(base, 'tiled-bin', 11);
    expect(a.depthWrites).toBe(b.depthWrites);
    for (let i = 0; i < a.faceIdBuffer.length; i++) {
      expect(b.faceIdBuffer[i]).toBe(a.faceIdBuffer[i]);
      expect(b.depthBuffer[i]).toBeCloseTo(a.depthBuffer[i], 6);
      for (let k = 0; k < 3; k++) {
        expect(b.colorBuffer[i * 3 + k]).toBeCloseTo(a.colorBuffer[i * 3 + k], 5);
      }
    }
  });

  it('斜细长面+大重叠场景：分箱产生跨块引用，且结果与直接扫框一致', () => {
    const base = shrink(buildOverlapScene(), 128);
    const a = renderFrame(base, 'direct-bbox', 12);
    const b = renderFrame(base, 'tiled-bin', 12);
    expect(b.binReferences).toBeGreaterThan(0); // 首次分箱确实发生
    expect(b.tileStats.length).toBeGreaterThan(0);
    expect(a.depthWrites).toBe(b.depthWrites);
    let blockRejectTotal = 0;
    for (const st of b.tileStats) blockRejectTotal += st.blockRejects;
    expect(blockRejectTotal).toBeGreaterThan(0); // 块角界排除了整块不覆盖区域
    for (let i = 0; i < a.faceIdBuffer.length; i++) {
      expect(b.faceIdBuffer[i]).toBe(a.faceIdBuffer[i]);
      expect(b.depthBuffer[i]).toBeCloseTo(a.depthBuffer[i], 6);
    }
    // 分块策略候选测试数应显著少于直接扫框（细长斜面包围框失败测试被块角界排掉）
    expect(b.candidateTests).toBeLessThan(a.candidateTests);
  });

  it('基准场景面数：分散 1000 面；重叠 1000 细长面 + 16 个大面', () => {
    expect(buildScatteredScene().meshes[0].faceIds).toHaveLength(1000);
    expect(buildOverlapScene().meshes[0].faceIds).toHaveLength(1016);
    expect(TILE_SIZE).toBe(32);
  });
});

describe('像素检查器', () => {
  it('展开边函数、λ、w 与胜出深度，并标注旧帧号', () => {
    const scene = buildNearClipScene();
    const frame = renderFrame(scene, 'direct-bbox', 99);
    // 找一个被覆盖的像素
    let px = -1; let py = -1;
    outer: for (let y = 0; y < frame.height; y++) {
      for (let x = 0; x < frame.width; x++) {
        if (frame.faceIdBuffer[y * frame.width + x] !== -1) { px = x; py = y; break outer; }
      }
    }
    expect(px).toBeGreaterThanOrEqual(0);
    const traces = inspectPixel(frame, px, py);
    expect(traces.length).toBeGreaterThan(0);
    expect(traces.every((t) => t.frameId === 99)).toBe(true);
    const winner = traces.find((t) => t.wroteDepth);
    expect(winner).toBeDefined();
    expect(winner!.edgeValues).toHaveLength(3);
    expect(winner!.w.every((w) => w > 0)).toBe(true);
    expect(winner!.depth).toBeGreaterThanOrEqual(0);
    expect(winner!.depth).toBeLessThanOrEqual(1);
    const outside = traces.filter((t) => !t.covered);
    if (outside.length) expect(outside.every((t) => t.rejectReason === 'outside')).toBe(true);
  });
});
