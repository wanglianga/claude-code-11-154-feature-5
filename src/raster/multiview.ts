// 平行轴多视图台：N 个相机中心沿世界 X 轴等距排布，全部朝 -Z、无旋转、不会聚。
// 关键点不是“把单眼画面左右平移”：每眼独立做视图投影、齐次裁剪、深度仲裁与像素来源；
// 近面水平窗随眼位平移 -n·e/d（off-axis 视锥），使世界 z=-d（会合平面）上的点
// 在所有视图落同一归一横坐标——这是真正的立体成像，被一眼遮住的部分可在另一眼露出。

import { frustumMatrix, identity, invertMat4, lookAt, multiply, perspective, transformPoint, type Mat4, type Vec3 } from './math';
import { rgb } from './scenes';
import type { EyeViewResult } from './types';
import type { PerspectiveCamera, RGB, Scene, TriangleMesh } from './types';

/** 平行轴多视图台参数（用户可调） */
export interface MultiViewRig {
  /** 视图数（眼数），整数 1..32 */
  viewCount: number;
  /** 相邻眼距（世界单位，>0；眼 i 的 x 坐标 = (i-(N-1)/2)·eyeSpacing） */
  eyeSpacing: number;
  /** 会合平面距离 d（>0），世界平面 z=-d 上的点投影与眼位无关 */
  convergenceDistance: number;
  /** 近面距离 n（>0） */
  near: number;
  /** 远面距离 f（>n） */
  far: number;
  /** 垂直视场角（度），所有眼共用；垂直窗也因此完全相同 */
  fovYDeg: number;
  /** 宽高比，所有眼共用 */
  aspect: number;
  /** 眼阵列在世界中的整体位置（阵列中心的 y、z；x 恒为阵列中心 0 偏移基准） */
  center: [number, number, number];
}

/** 单只眼的完整相机定义与窗参数（导出即靠它重现视图） */
export interface EyeCamera {
  /** 视图号 0..N-1 */
  viewIndex: number;
  /** 世界空间眼位 */
  eye: [number, number, number];
  /** 注视点：眼位正前方（朝 -Z），平行轴 => 所有眼朝向完全相同、无会聚旋转 */
  target: [number, number, number];
  up: [number, number, number];
  /** 近面窗（相机空间，单位与世界一致）；垂直窗 [bottom,top] 各眼相同 */
  window: { left: number; right: number; bottom: number; top: number };
  near: number;
  far: number;
  fovYDeg: number;
  aspect: number;
  /** 视图矩阵（列主序 4×4，普通数组便于 JSON 导出） */
  viewMatrix: number[];
  /** off-axis 投影矩阵 */
  projectionMatrix: number[];
  /** 兼容 PerspectiveCamera 的相机对象，可直接喂给单视图渲染器 */
  camera: PerspectiveCamera;
}

export const MIN_VIEWS = 1;
export const MAX_VIEWS = 32;

export function defaultRig(): MultiViewRig {
  return {
    viewCount: 2,
    eyeSpacing: 2,
    convergenceDistance: 4,
    near: 0.5,
    far: 50,
    fovYDeg: 60,
    aspect: 1,
    center: [0, 0, 0],
  };
}

/** 参数校验，返回可读错误（空串表示合法） */
export function validateRig(rig: MultiViewRig): string {
  if (!Number.isInteger(rig.viewCount) || rig.viewCount < MIN_VIEWS || rig.viewCount > MAX_VIEWS) {
    return `视图数必须是 ${MIN_VIEWS}..${MAX_VIEWS} 的整数`;
  }
  if (!(rig.eyeSpacing > 0)) return '相邻眼距必须 > 0';
  if (!(rig.convergenceDistance > 0)) return '会合平面距离 d 必须 > 0';
  if (!(rig.near > 0)) return '近面必须 > 0';
  if (!(rig.far > rig.near)) return '远面必须大于近面';
  if (!(rig.fovYDeg > 0 && rig.fovYDeg < 180)) return '垂直视场角须在 (0,180)';
  if (!(rig.aspect > 0)) return '宽高比必须 > 0';
  return '';
}

/** 对称垂直窗半高/半宽（相机空间近面处的窗尺寸，注意窗本身定义在 z=-n 平面上） */
function symmetricWindow(rig: MultiViewRig): { halfW: number; halfH: number } {
  const halfH = rig.near * Math.tan((rig.fovYDeg * Math.PI) / 360);
  return { halfH, halfW: halfH * rig.aspect };
}

/** 眼 i 的世界 x 坐标：阵列关于中心眼（或两眼正中）对称 */
export function eyeX(rig: MultiViewRig, i: number): number {
  return (i - (rig.viewCount - 1) / 2) * rig.eyeSpacing + rig.center[0];
}

/**
 * 构造全部眼相机。
 *
 * 平行轴几何：眼 e=(e_x, cy, cz)，朝 -Z。取对称半窗 (halfW, halfH)，
 * 近面水平窗随眼平移  -n·e/d（世界 x 方向位移折算到相机空间）：
 *   left  = -halfW - n·e_x/d，right = halfW - n·e_x/d
 * 垂直窗 [bottom,top]=[-halfH,halfH] 所有眼完全相同。
 */
export function buildEyeCameras(rig: MultiViewRig): EyeCamera[] {
  const err = validateRig(rig);
  if (err) throw new Error(`多视图台参数非法：${err}`);
  const { halfW, halfH } = symmetricWindow(rig);
  const n = rig.near;
  const eyes: EyeCamera[] = [];

  for (let i = 0; i < rig.viewCount; i++) {
    const ex = eyeX(rig, i);
    const eye: [number, number, number] = [ex, rig.center[1], rig.center[2]];
    const target: [number, number, number] = [ex, rig.center[1], rig.center[2] - 1];
    const up: [number, number, number] = [0, 1, 0];
    // 水平窗平移量 = -n·e/d；垂直窗不动
    const shift = (-n * ex) / rig.convergenceDistance;
    const window = {
      left: -halfW + shift,
      right: halfW + shift,
      bottom: -halfH,
      top: halfH,
    };
    const viewMatrix = lookAt(eye, target, up);
    const projectionMatrix = frustumMatrix(window.left, window.right, window.bottom, window.top, n, rig.far);
    const camera: PerspectiveCamera = {
      eye,
      target,
      up,
      fovYDeg: rig.fovYDeg,
      aspect: rig.aspect,
      near: n,
      far: rig.far,
      frustum: { ...window },
    };
    eyes.push({
      viewIndex: i,
      eye,
      target,
      up,
      window,
      near: n,
      far: rig.far,
      fovYDeg: rig.fovYDeg,
      aspect: rig.aspect,
      viewMatrix: Array.from(viewMatrix),
      projectionMatrix: Array.from(projectionMatrix),
      camera,
    });
  }
  return eyes;
}

// ---- 投影公式直接核验（不经过光栅器，纯代数） ----

/**
 * 世界点 P=(x,y,z) 在眼 e 下的归一横坐标（NDC x ∈ [-1,1]）。
 * 相机空间：x_c = x-e，z_c 深度 = -(z-e_z)（眼朝 -Z，取正深度）。
 * 近面水平窗 left=-halfW-n·e/d、right=halfW-n·e/d，
 * NDC_x = (2n·x_c/(-z) - (left+right)) / (right-left)，代入窗平移即得下式。
 */
export function normalizedScreenX(
  rig: MultiViewRig,
  eyeXPos: number,
  worldX: number,
  worldZ: number,
): number {
  const { halfW } = symmetricWindow(rig);
  const depth = -(worldZ - rig.center[2]); // 正深度
  const xc = worldX - eyeXPos;
  const shift = (-rig.near * eyeXPos) / rig.convergenceDistance; // 窗心偏移
  // NDC_x：把相机空间投影 x = n·xc/depth 映到 [left,right] -> [-1,1]
  const projX = (rig.near * xc) / depth;
  return (projX - shift) / halfW;
}

export interface ParallaxProbe {
  eye: number;
  z: number;
  ndcX: number;
}

/**
 * 题目指定算例：眼 e=-1 与 1、d=4，世界 x=0 的点分别在 z=-4、-2、-8 时，
 * 列出两只眼的归一横坐标。
 * 结论（程序核验而非靠眯眼）：
 *   z=-4（会合平面）：两眼 ndcX 完全相同；
 *   z=-2（平面前/更近）与 z=-8（平面后/更远）：水平视差符号相反；
 *   远物体（z=-8）的视差量绝对值小于近物体（z=-2）。
 */
export function convergenceProbe(rig: MultiViewRig): {
  probes: ParallaxProbe[];
  sameAtConvergence: boolean;
  oppositeSign: boolean;
  farSmaller: boolean;
} {
  const eyes = [eyeX(rig, 0), eyeX(rig, rig.viewCount - 1)];
  const zs = [-rig.convergenceDistance, -rig.convergenceDistance / 2, -rig.convergenceDistance * 2];
  const probes: ParallaxProbe[] = [];
  for (const e of eyes) {
    for (const z of zs) {
      probes.push({ eye: e, z, ndcX: normalizedScreenX(rig, e, 0, z) });
    }
  }
  const at = (e: number, z: number): number => probes.find((p) => p.eye === e && p.z === z)!.ndcX;
  const [e0, e1] = eyes;
  const d = rig.convergenceDistance;
  const sameAtConvergence = Math.abs(at(e0, -d) - at(e1, -d)) <= 1e-9;
  const nearParallax = at(e1, -d / 2) - at(e0, -d / 2);
  const farParallax = at(e1, -2 * d) - at(e0, -2 * d);
  const oppositeSign = nearParallax * farParallax < 0;
  const farSmaller = Math.abs(farParallax) < Math.abs(nearParallax);
  return { probes, sameAtConvergence, oppositeSign, farSmaller };
}

// ---- 世界射线：从眼号 + 眼内像素反算 ----

export interface WorldRay {
  viewIndex: number;
  eye: [number, number, number];
  /** 射线方向（单位向量，朝 -Z 一侧） */
  dir: [number, number, number];
  /** 该像素在近面窗上对应的相机空间点 */
  nearPoint: [number, number, number];
}

/**
 * 由眼相机与眼内像素（左下原点）反算世界射线。
 * 像素中心 -> NDC -> 近面窗点（相机空间 z=-n）-> 视图逆变换回世界 -> 方向归一化。
 */
export function pixelToWorldRay(
  eyeCam: EyeCamera,
  px: number,
  py: number,
  width: number,
  height: number,
): WorldRay {
  const ndcX = ((px + 0.5) / width) * 2 - 1;
  const ndcY = ((py + 0.5) / height) * 2 - 1;
  const { left, right, bottom, top } = eyeCam.window;
  // NDC -> 近面窗（相机空间）
  const cx = left + ((ndcX + 1) / 2) * (right - left);
  const cy = bottom + ((ndcY + 1) / 2) * (top - bottom);
  const nearCam: Vec3 = [cx, cy, -eyeCam.near];
  // 视图矩阵的列即相机局部轴在世界中的方向（视图逆旋转 = 其转置）
  const v = eyeCam.viewMatrix;
  const axisX: Vec3 = [v[0], v[1], v[2]];
  const axisY: Vec3 = [v[4], v[5], v[6]];
  const axisZ: Vec3 = [v[8], v[9], v[10]];
  const worldNear: Vec3 = [
    eyeCam.eye[0] + axisX[0] * nearCam[0] + axisY[0] * nearCam[1] + axisZ[0] * nearCam[2],
    eyeCam.eye[1] + axisX[1] * nearCam[0] + axisY[1] * nearCam[1] + axisZ[1] * nearCam[2],
    eyeCam.eye[2] + axisX[2] * nearCam[0] + axisY[2] * nearCam[1] + axisZ[2] * nearCam[2],
  ];
  const dx = worldNear[0] - eyeCam.eye[0];
  const dy = worldNear[1] - eyeCam.eye[1];
  const dz = worldNear[2] - eyeCam.eye[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  return {
    viewIndex: eyeCam.viewIndex,
    eye: [...eyeCam.eye],
    dir: [dx / len, dy / len, dz / len],
    nearPoint: worldNear,
  };
}

// ---- 多视图专用基础场景 ----

function makePlane(
  id: string,
  name: string,
  center: [number, number, number],
  size: [number, number],
  colors: [RGB, RGB, RGB, RGB],
  zJitter = 0,
): TriangleMesh {
  const [w, h] = size;
  const [cx, cy, cz] = center;
  const corners: Array<[number, number, number]> = [
    [cx - w / 2, cy - h / 2, cz],
    [cx + w / 2, cy - h / 2, cz + zJitter],
    [cx + w / 2, cy + h / 2, cz + zJitter],
    [cx - w / 2, cy + h / 2, cz],
  ];
  const vertices = corners.map((p, i) => ({ pos: p, color: { ...colors[i] } }));
  const indices = [0, 1, 2, 0, 2, 3];
  const fid0 = 0;
  return {
    id,
    name,
    vertices,
    indices,
    faceIds: [fid0, fid0 + 1],
    modelMatrix: Array.from(identity()),
    visible: true,
  };
}

/**
 * 多视图基础场景：
 *  - 参考平面（z=-d 会合平面上）：所有视图落同一位置，验证“同屏坐标”；
 *  - 前/后两个视差物体：在平面前、后产生符号相反的水平视差；
 *  - 两块前后相错的面：验证单眼新露区域（一眼被挡、另一眼露出）；
 *  - 跨近面三角形：验证每眼独立齐次裁剪；
 *  - 奇数眼数时正中的中心眼与阵列对称。
 */
export function buildMultiViewScene(rig: MultiViewRig): Scene {
  const d = rig.convergenceDistance;
  const n = rig.near;
  const meshes: TriangleMesh[] = [];

  // 参考平面：放在会合平面 z=-d 的顶部小方块（不遮挡中下部视差物），
  // 它在所有视图落同一屏幕位置——验证“同屏坐标与眼位无关”。
  meshes.push(
    makePlane(
      'reference-plane',
      `参考平面（z=-d=${-d}，顶部）`,
      [0, 1.85, -d],
      [1.1, 1.1],
      [rgb(0.32, 0.36, 0.45), rgb(0.4, 0.44, 0.55), rgb(0.46, 0.5, 0.62), rgb(0.36, 0.4, 0.5)],
    ),
  );

  // 前物体（比会合平面近）：红色竖条，居中
  meshes.push(
    makePlane(
      'front-object',
      `前视差物（z=${-d / 2}，平面前）`,
      [0, 0.1, -d / 2],
      [0.6, 1.5],
      [rgb(0.95, 0.3, 0.25), rgb(0.95, 0.45, 0.3), rgb(1, 0.5, 0.35), rgb(0.9, 0.25, 0.2)],
    ),
  );

  // 后物体（比会合平面远）：青色竖条，更宽，两侧从前条边缘露出
  meshes.push(
    makePlane(
      'back-object',
      `后视差物（z=${-2 * d}，平面后）`,
      [0, 0.1, -2 * d],
      [0.9, 1.8],
      [rgb(0.2, 0.8, 0.85), rgb(0.3, 0.85, 0.9), rgb(0.35, 0.9, 0.95), rgb(0.15, 0.7, 0.8)],
    ),
  );

  // 两块前后相错的面（下部，不被顶部参考平面覆盖）：
  // 前小块偏左、更近；后大块偏右、更远。眼沿 X 移动时，后块右缘在某只眼被挡、另一只眼露出。
  meshes.push(
    makePlane(
      'occluder-front',
      '前遮挡块（偏左、更近）',
      [-1.0, -1.7, -d * 0.75],
      [1.2, 1.0],
      [rgb(0.95, 0.75, 0.2), rgb(0.95, 0.8, 0.3), rgb(1, 0.85, 0.35), rgb(0.9, 0.7, 0.15)],
    ),
  );
  meshes.push(
    makePlane(
      'occluded-back',
      '后被挡块（偏右、更远）',
      [-0.3, -1.7, -d * 1.25],
      [1.6, 1.1],
      [rgb(0.55, 0.35, 0.9), rgb(0.6, 0.4, 0.95), rgb(0.65, 0.45, 1), rgb(0.5, 0.3, 0.85)],
    ),
  );

  // 跨近面三角形：近顶点在眼与近面之间（z=-n·0.5），远边两点在远侧；
  // 正面朝 +Z（远边横向展开、近顶点居中），保证两只眼都判为正面并各自独立裁出多片。
  const nearTri: TriangleMesh = {
    id: 'near-crossing',
    'name': `跨近面三角（近面 n=${n}）`,
    vertices: [
      { pos: [-1.2, -1.0, -d * 0.9], color: rgb(1, 0.2, 0.2) },
      { pos: [1.2, -1.0, -d * 0.9], color: rgb(0.2, 1, 0.3) },
      { pos: [0, 0.8, -n * 0.5], color: rgb(0.3, 0.4, 1) },
    ],
    indices: [0, 1, 2],
    faceIds: [1000],
    modelMatrix: Array.from(identity()),
    visible: true,
  };
  meshes.push(nearTri);

  return {
    meshes,
    // 占位相机：实际渲染以 buildEyeCameras(rig) 为准
    camera: {
      eye: [0, 0, 0],
      target: [0, 0, -1],
      up: [0, 1, 0],
      fovYDeg: rig.fovYDeg,
      aspect: rig.aspect,
      near: rig.near,
      far: rig.far,
    },
    resolution: 256,
    background: rgb(0.02, 0.02, 0.03),
  };
}

// ---- 共享记账：两种世界坐标组织方式的真实复用边界 ----

export interface SharingAccounting {
  vertexCount: number;
  viewCount: number;
  /** 每顶点模型→世界变换（4×4 矩阵乘 vec4）次数 */
  modelTransforms: number;
  /** 视图×投影矩阵作用到顶点的次数 */
  viewProjectionTransforms: number;
  /**
   * 物化世界坐标时驻留字节（每顶点 xyzw 四个 float32 = 16 字节）。
   * 逐视图重做模型变换时该数组不存在（0 字节）。
   */
  worldArrayBytes: number;
  /** 模型矩阵数量（场景共用，改一个物体只动其中一份） */
  modelMatrixCount: number;
}

/**
 * 题目要求的记账。给定两种组织：
 *  A. 逐视图重做模型→世界：不保留世界大副本，每眼都重算模型乘法；
 *  B. 先物化共享世界坐标：模型乘法只做一次并驻留，各眼只做视图投影。
 * 对十万顶点、32 视图与单视图分别计数，并显式列出哪些数据在“只改眼距”与
 * “只改一个物体模型矩阵”时真可复用（屏幕输出缓存不算共享几何）。
 */
export function accountSharing(vertexCount: number, viewCount: number): {
  perViewRecompute: SharingAccounting;
  materializedWorld: SharingAccounting;
} {
  const perViewRecompute: SharingAccounting = {
    vertexCount,
    viewCount,
    modelTransforms: vertexCount * viewCount,
    viewProjectionTransforms: vertexCount * viewCount,
    worldArrayBytes: 0,
    modelMatrixCount: 1,
  };
  const materializedWorld: SharingAccounting = {
    vertexCount,
    viewCount,
    modelTransforms: vertexCount, // 只做一次
    viewProjectionTransforms: vertexCount * viewCount,
    worldArrayBytes: vertexCount * 4 * 4, // xyzw × float32
    modelMatrixCount: 1,
  };
  return { perViewRecompute, materializedWorld };
}

export interface ReuseRule {
  change: string;
  reusable: string[];
  mustRedo: string[];
}

/** 两种变更下的数据复用边界（屏幕输出缓存不是共享几何，不得计入可复用） */
export function reuseRules(): ReuseRule[] {
  return [
    {
      change: '只改相邻眼距（几何/模型矩阵不变）',
      reusable: [
        '模型矩阵与全部模型→世界变换结果（世界坐标完全不变）',
        '若采用物化世界坐标：整个共享世界数组原样复用',
        '场景三角形索引、稳定面号、顶点颜色',
      ],
      mustRedo: [
        '每只眼的眼位、视图矩阵与 off-axis 投影（水平窗平移 -n·e/d 改变）',
        '每眼独立的视图投影、齐次裁剪、深度仲裁与像素来源',
        'quilt/并排屏幕输出（它只是搬运结果，不能反过来充当共享几何）',
      ],
    },
    {
      change: '只改一个物体的模型矩阵（眼台不变）',
      reusable: [
        '眼位、所有眼的视图矩阵、投影矩阵与近面窗参数',
        '其他物体的模型→世界变换结果与（若物化）其世界坐标',
        '不涉及该物体的裁剪片与深度结论可保留，但工程上整帧重算更简单',
      ],
      mustRedo: [
        '该物体自己的模型→世界变换（逐视图组织下每眼都要重算它；物化组织下只重算它一次并更新世界数组驻留）',
        '全部眼对该物体的视图投影、裁剪、深度/像素仲裁（遮挡关系可能变化）',
      ],
    },
  ];
}

/** 供 UI/导出展示：把矩阵与窗参数整理成可 JSON 重现的描述 */
export interface EyeDescription {
  rig: MultiViewRig;
  eyeCount: number;
  eyes: Array<{
    viewIndex: number;
    eye: [number, number, number];
    target: [number, number, number];
    up: [number, number, number];
    nearWindow: EyeCamera['window'];
    near: number;
    far: number;
    fovYDeg: number;
    aspect: number;
    viewMatrixColumnMajor: number[];
    projectionMatrixColumnMajor: number[];
  }>;
}

export function describeEyes(rig: MultiViewRig, eyes: EyeCamera[]): EyeDescription {
  return {
    rig: { ...rig },
    eyeCount: eyes.length,
    eyes: eyes.map((e) => ({
      viewIndex: e.viewIndex,
      eye: e.eye,
      target: e.target,
      up: e.up,
      nearWindow: e.window,
      near: e.near,
      far: e.far,
      fovYDeg: e.fovYDeg,
      aspect: e.aspect,
      viewMatrixColumnMajor: e.viewMatrix,
      projectionMatrixColumnMajor: e.projectionMatrix,
    })),
  };
}

/** 用普通对称透视（单视图/校验用） */
export function makeSymmetricProjection(rig: MultiViewRig): Mat4 {
  return perspective(rig.fovYDeg, rig.aspect, rig.near, rig.far);
}

/** 视图投影合并矩阵（测试/导出用） */
export function eyeViewProjection(eye: EyeCamera): Mat4 {
  return multiply(
    new Float32Array(eye.projectionMatrix),
    new Float32Array(eye.viewMatrix),
  );
}

// ---- 同一世界点跨眼状态：投影到各眼，判定可见 / 被挡 / 出屏 ----

export interface ProjectedPoint {
  /** 是否落在该眼视锥内（w>0 且 NDC 落在 [-1,1]） */
  inFrustum: boolean;
  ndc: [number, number, number];
  /** 眼内像素（左下原点，取整前的连续坐标） */
  sx: number;
  sy: number;
  /** 覆盖到的像素整数坐标；出屏为 null */
  pixel: { x: number; y: number } | null;
  /** 该点自身的深度缓冲值 [0,1]（越小越近） */
  ownDepth: number;
}

/** 把一个世界点投影进指定眼 */
export function projectWorldPoint(
  eye: EyeCamera,
  world: [number, number, number],
  size: number,
): ProjectedPoint {
  const mvp = eyeViewProjection(eye);
  const clip = transformPoint(mvp, world);
  const w = clip[3];
  const ndc: [number, number, number] = [clip[0] / w, clip[1] / w, clip[2] / w];
  const inFrustum =
    w > 0 && ndc.every((v) => v >= -1 - 1e-6 && v <= 1 + 1e-6);
  const sx = (ndc[0] + 1) * 0.5 * size;
  const sy = (ndc[1] + 1) * 0.5 * size;
  const px = Math.floor(sx);
  const py = Math.floor(sy);
  const onScreen = px >= 0 && px < size && py >= 0 && py < size;
  return {
    inFrustum,
    ndc,
    sx,
    sy,
    pixel: onScreen ? { x: px, y: py } : null,
    ownDepth: ndc[2] * 0.5 + 0.5,
  };
}

export type PointEyeStatus = 'visible' | 'occluded' | 'offscreen';

export interface CrossEyePointStatus {
  viewIndex: number;
  eye: [number, number, number];
  status: PointEyeStatus;
  pixel: { x: number; y: number } | null;
  ownDepth: number;
  /** 被挡时，挡住它的胜出面号与该像素深度；可见/出屏时为 null */
  winnerFaceId: number | null;
  winnerMeshId: string | null;
  bufferDepth: number | null;
}

/**
 * 同一世界点在所有眼的状态。绝不强行把被挡点画出来：这里只读各眼已独立
 * 渲染好的深度/面号缓冲做比对，被挡即标 occluded，不修改任何像素。
 */
export function pointStatusAcrossEyes(
  frame: EyeViewResult[],
  eyes: EyeCamera[],
  world: [number, number, number],
): CrossEyePointStatus[] {
  const size = frame[0]?.width ?? 0;
  return eyes.map((eye, i) => {
    const r = frame[i];
    const proj = projectWorldPoint(eye, world, size);
    if (!proj.pixel) {
      return {
        viewIndex: i,
        eye: eye.eye,
        status: 'offscreen' as PointEyeStatus,
        pixel: null,
        ownDepth: proj.ownDepth,
        winnerFaceId: null,
        winnerMeshId: null,
        bufferDepth: null,
      };
    }
    const { x, y } = proj.pixel;
    const idx = y * size + x;
    const winnerFaceId = r.faceIdBuffer[idx];
    const bufferDepth = r.depthBuffer[idx];
    const tol = 1e-7 * Math.max(1, Math.abs(bufferDepth), Math.abs(proj.ownDepth));
    let status: PointEyeStatus;
    if (winnerFaceId === -1) {
      status = 'visible'; // 该像素无任何面，点直接可见
    } else if (proj.ownDepth <= bufferDepth + tol) {
      status = 'visible'; // 点不比现有面远
    } else {
      status = 'occluded';
    }
    return {
      viewIndex: i,
      eye: eye.eye,
      status,
      pixel: proj.pixel,
      ownDepth: proj.ownDepth,
      winnerFaceId: status === 'occluded' ? winnerFaceId : null,
      winnerMeshId: status === 'occluded' ? r.faceMeshMap.get(winnerFaceId) ?? null : null,
      bufferDepth: status === 'occluded' ? bufferDepth : null,
    };
  });
}

/** 求逆视图投影，把某眼某像素（左下原点）在指定世界深度 z 处的世界点解出（射线取点用） */
export function unprojectAtWorldZ(
  eye: EyeCamera,
  px: number,
  py: number,
  width: number,
  height: number,
  worldZ: number,
): [number, number, number] {
  const ndcX = ((px + 0.5) / width) * 2 - 1;
  const ndcY = ((py + 0.5) / height) * 2 - 1;
  const inv = invertMat4(eyeViewProjection(eye));
  // 近 (ndcZ=-1) 与远 (ndcZ=1) 各反投影一个齐次点，得到世界射线，再求与 z=worldZ 交点
  const pick = (nz: number): Vec3 => {
    const h = transformPoint(inv, [ndcX, ndcY, nz]); // transformPoint 内部补 w=1
    return [h[0] / h[3], h[1] / h[3], h[2] / h[3]];
  };
  const pNear = pick(-1);
  const pFar = pick(1);
  const t = (worldZ - pNear[2]) / (pFar[2] - pNear[2]);
  return [
    pNear[0] + (pFar[0] - pNear[0]) * t,
    pNear[1] + (pFar[1] - pNear[1]) * t,
    worldZ,
  ];
}
