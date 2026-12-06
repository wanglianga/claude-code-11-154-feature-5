// 场景工厂与网格编辑助手。所有随机数据用确定性 PRNG，保证基准可复现。

import { identity } from './math';
import type { PerspectiveCamera, RGB, Scene, TriangleMesh } from './types';

/** 可复现伪随机数生成器（mulberry32） */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function defaultCamera(): PerspectiveCamera {
  return {
    eye: [0, 0, 0],
    target: [0, 0, -1],
    up: [0, 1, 0],
    fovYDeg: 60,
    aspect: 1,
    near: 0.5,
    far: 50,
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function rgb(r: number, g: number, b: number): RGB {
  return { r: clamp01(r), g: clamp01(g), b: clamp01(b) };
}

/**
 * 若三角形在 xy 平面（相机视角）上为顺时针，交换后两个顶点改为逆时针，
 * 避免随机生成的面被背面剔除。
 */
function ensureCCW(
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
): [[number, number, number], [number, number, number], [number, number, number]] {
  const cross2 =
    (p1[0] - p0[0]) * (p2[1] - p0[1]) -
    (p1[1] - p0[1]) * (p2[0] - p0[0]);
  return cross2 >= 0 ? [p0, p1, p2] : [p0, p2, p1];
}

/** 场景 A：1000 个分散小三角面，画面大片空白，直接扫框很轻 */
export function buildScatteredScene(seed = 42): Scene {
  const rnd = mulberry32(seed);
  const vertices: TriangleMesh['vertices'] = [];
  const indices: number[] = [];
  const faceIds: number[] = [];
  const palette: RGB[] = [
    rgb(0.95, 0.25, 0.2), rgb(0.2, 0.8, 0.35), rgb(0.25, 0.45, 0.95),
    rgb(0.95, 0.75, 0.15), rgb(0.7, 0.3, 0.95), rgb(0.15, 0.85, 0.85),
  ];
  for (let f = 0; f < 1000; f++) {
    const cx = (rnd() - 0.5) * 7;
    const cy = (rnd() - 0.5) * 7;
    const cz = -2 - rnd() * 8;
    const s = 0.08 + rnd() * 0.22;
    const a0 = rnd() * Math.PI * 2;
    const a1 = a0 + (1 / 3 + rnd() / 4) * Math.PI * 2;
    const a2 = a0 + (2 / 3 + rnd() / 4) * Math.PI * 2;
    const base = vertices.length;
    const pts = ensureCCW(
      [cx + Math.cos(a0) * s, cy + Math.sin(a0) * s, cz],
      [cx + Math.cos(a1) * s, cy + Math.sin(a1) * s, cz + (rnd() - 0.5) * s],
      [cx + Math.cos(a2) * s, cy + Math.sin(a2) * s, cz + (rnd() - 0.5) * s],
    );
    const col = palette[f % palette.length];
    for (const p of pts) {
      vertices.push({
        pos: p,
        color: rgb(
          clamp01(col.r + (rnd() - 0.5) * 0.2),
          clamp01(col.g + (rnd() - 0.5) * 0.2),
          clamp01(col.b + (rnd() - 0.5) * 0.2),
        ),
      });
    }
    indices.push(base, base + 1, base + 2);
    faceIds.push(f);
  }
  const mesh: TriangleMesh = {
    id: 'scattered-1000',
    name: '1000 个分散小面',
    vertices,
    indices,
    faceIds,
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  return {
    meshes: [mesh],
    camera: defaultCamera(),
    resolution: 1024,
    background: rgb(0.02, 0.02, 0.03),
  };
}

/** 场景 B：1000 条横跨屏幕的斜细长面，并夹若干大重叠面，屏块被反复访问 */
export function buildOverlapScene(seed = 7): Scene {
  const rnd = mulberry32(seed);
  const vertices: TriangleMesh['vertices'] = [];
  const indices: number[] = [];
  const faceIds: number[] = [];
  let fid = 0;

  const pushTri = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    c: RGB,
  ) => {
    const pts = ensureCCW(p0, p1, p2);
    const base = vertices.length;
    for (const p of pts) vertices.push({ pos: p, color: { ...c } });
    indices.push(base, base + 1, base + 2);
    faceIds.push(fid++);
  };

  for (let i = 0; i < 1000; i++) {
    // 沿对角线横跨视野的细长条：两端离屏很远，宽度很窄，深度随机
    const z0 = -2 - rnd() * 6;
    const z1 = z0 + (rnd() - 0.5) * 1.5;
    const t = rnd();
    const yOff = (rnd() - 0.5) * 2.4;
    const width = 0.02 + rnd() * 0.08;
    const p0: [number, number, number] = [-9, -9 + yOff, z0];
    const p1: [number, number, number] = [9, 9 + yOff, z1];
    const p2: [number, number, number] = [-9 + width * 4, -9 + yOff + width, z0 + 0.3];
    const col = rgb(0.2 + rnd() * 0.8, 0.2 + rnd() * 0.8, 0.2 + rnd() * 0.8);
    pushTri(p0, p1, p2, col);
    void t;
  }

  // 大重叠面：8 个覆盖大部分视野的四边形（每块 2 个三角形），深度穿插
  for (let q = 0; q < 8; q++) {
    const z = -2.5 - q * 0.9 - rnd() * 0.2;
    const half = 3.2 + rnd() * 1.2;
    const c1 = rgb(rnd(), rnd(), rnd());
    const c2 = rgb(rnd(), rnd(), rnd());
    const base = vertices.length;
    const corners: Array<[number, number, number]> = [
      [-half, -half, z], [half, -half, z], [half, half, z], [-half, half, z],
    ];
    for (const p of corners) vertices.push({ pos: p, color: { ...c1 } });
    (vertices[base + 2] as { color: RGB }).color = { ...c2 };
    (vertices[base + 3] as { color: RGB }).color = { ...c2 };
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    faceIds.push(fid++, fid++);
  }

  const mesh: TriangleMesh = {
    id: 'overlap-1000',
    name: '1000 斜细长面 + 大重叠面',
    vertices,
    indices,
    faceIds,
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  return {
    meshes: [mesh],
    camera: defaultCamera(),
    resolution: 1024,
    background: rgb(0.02, 0.02, 0.03),
  };
}

/** 近平面穿越场景：一个三角形跨在近平面两侧，应被连续裁出多片而非整面消失 */
export function buildNearClipScene(): Scene {
  const mesh: TriangleMesh = {
    id: 'near-clip',
    name: '穿越近平面的三角形',
    vertices: [
      // 一个顶点在相机与近平面之间（z=-0.2，near=0.5），另两个在远侧
      { pos: [-0.8, -0.8, -0.2], color: rgb(1, 0, 0) },
      { pos: [1.2, -0.6, -4], color: rgb(0, 1, 0) },
      { pos: [0.2, 1.2, -4], color: rgb(0, 0, 1) },
    ],
    indices: [0, 1, 2],
    faceIds: [0],
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  const cam = defaultCamera();
  cam.near = 0.5;
  return {
    meshes: [mesh],
    camera: cam,
    resolution: 256,
    background: rgb(0.02, 0.02, 0.03),
  };
}

/** 默认启动场景：一个彩色立方体 + 一个地面网格 */
export function buildDefaultScene(): Scene {
  const cube = makeCube();
  return {
    meshes: [cube],
    camera: { ...defaultCamera(), eye: [2.2, 1.6, 3.2], target: [0, 0, 0] },
    resolution: 1024,
    background: rgb(0.03, 0.035, 0.05),
  };
}

export function makeCube(): TriangleMesh {
  type V = TriangleMesh['vertices'][number];
  const c = (r: number, g: number, b: number): RGB => rgb(r, g, b);
  const verts: V[] = [
    { pos: [-1, -1, -1], color: c(0.9, 0.2, 0.2) },
    { pos: [1, -1, -1], color: c(0.9, 0.5, 0.2) },
    { pos: [1, 1, -1], color: c(0.9, 0.9, 0.2) },
    { pos: [-1, 1, -1], color: c(0.2, 0.9, 0.3) },
    { pos: [-1, -1, 1], color: c(0.2, 0.5, 0.95) },
    { pos: [1, -1, 1], color: c(0.5, 0.2, 0.95) },
    { pos: [1, 1, 1], color: c(0.95, 0.3, 0.7) },
    { pos: [-1, 1, 1], color: c(0.2, 0.9, 0.9) },
  ];
  // 统一逆时针（从面外侧看）
  const indices = [
    0, 2, 1, 0, 3, 2, // 后
    4, 5, 6, 4, 6, 7, // 前
    0, 1, 5, 0, 5, 4, // 下
    3, 7, 6, 3, 6, 2, // 上
    0, 4, 7, 0, 7, 3, // 左
    1, 2, 6, 1, 6, 5, // 右
  ];
  return {
    id: 'cube',
    name: '彩色立方体',
    vertices: verts,
    indices,
    faceIds: indices.filter((_, i) => i % 3 === 0).map((_, i) => i),
    modelMatrix: Array.from(identity()),
    visible: true,
  };
}

// ---- 网格编辑：稳定面号 ----

/** 新增三角形，返回新网格；新面号 = 现有最大面号 + 1，旧面号一律不变 */
export function addTriangle(
  mesh: TriangleMesh,
  points: [TriangleMesh['vertices'][number], TriangleMesh['vertices'][number], TriangleMesh['vertices'][number]],
): TriangleMesh {
  const base = mesh.vertices.length;
  const existing = mesh.faceIds ?? [];
  const nextId = existing.length ? Math.max(...existing) + 1 : 0;
  return {
    ...mesh,
    vertices: [...mesh.vertices, ...points],
    indices: [...mesh.indices, base, base + 1, base + 2],
    faceIds: [...existing, nextId],
  };
}

/** 删除第 localFace 个三角形；其余面号保持不变 */
export function removeTriangle(mesh: TriangleMesh, localFace: number): TriangleMesh {
  const vertices = mesh.vertices.map((v) => ({ ...v, color: { ...v.color } }));
  const indices: number[] = [];
  const faceIds: number[] = [];
  const old = mesh.faceIds ?? mesh.indices.filter((_, i) => i % 3 === 0).map((_, i) => i);
  for (let f = 0; f < mesh.indices.length / 3; f++) {
    if (f === localFace) continue;
    indices.push(mesh.indices[f * 3], mesh.indices[f * 3 + 1], mesh.indices[f * 3 + 2]);
    faceIds.push(old[f]);
  }
  return { ...mesh, vertices, indices, faceIds };
}
