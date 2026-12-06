// 全局类型定义：场景、网格、相机、管线产物

/** 线性 RGB 顶点颜色，各分量限定 [0,1]（sRGB 转换由显示层负责） */
export interface RGB {
  r: number;
  g: number;
  b: number;
}

/** 场景中的一个顶点：模型空间位置 + 线性 RGB 颜色 */
export interface MeshVertex {
  pos: [number, number, number];
  color: RGB;
}

/**
 * 三角网格。
 * indices 中每 3 个顶点索引组成一个三角形；三角形在数组中的序号
 * （faceId = 该三角形在 faces 中的下标）在裁剪、分箱、像素追踪全程保持稳定，
 * 裁剪产生多个片段也不会改变其来源面号。
 */
export interface TriangleMesh {
  id: string;
  name: string;
  vertices: MeshVertex[];
  /** 长度为 3 的倍数 */
  indices: number[];
  /**
   * 可选稳定面号（每三角形一个，与 indices 中三角形顺序对齐）。
   * 编辑增删面时保留既有面号不变；缺省时由光栅器按序号分配。
   * 同深度仲裁与像素追踪都使用该号。
   */
  faceIds?: number[];
  /** 模型矩阵（列主序 4x4），把模型空间变到世界空间 */
  modelMatrix: number[];
  visible: boolean;
}

/** 透视相机：相机固定面向负 Z（右手系 lookAt 约定） */
export interface PerspectiveCamera {
  eye: [number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  /** 垂直视场角（度） */
  fovYDeg: number;
  aspect: number;
  /** 近/远平面，要求 0 < n < f */
  near: number;
  far: number;
  /**
   * 可选非对称近面窗（相机空间，平行轴多视图台使用）。
   * 给出后渲染器改用 off-axis 投影 frustumMatrix(l,r,b,t,near,far)；
   * 缺省为对称 perspective(fovYDeg, aspect, near, far)。
   */
  frustum?: { left: number; right: number; bottom: number; top: number };
}

export interface Scene {
  meshes: TriangleMesh[];
  camera: PerspectiveCamera;
  /** 输出正方形边长（像素），实验台固定 1024 */
  resolution: number;
  background: RGB;
}

/** 齐次裁剪空间顶点（透视除法之前） */
export interface ClipVertex {
  /** 齐次坐标 [x,y,z,w] */
  v: [number, number, number, number];
  /** 随同一线性参数插值得到的线性 RGB */
  color: RGB;
  /** 对原三角形三个顶点的重心权重，之和为 1（裁剪边上线性插值保持） */
  bary: [number, number, number];
}

/** 裁剪输出的一个三角片段，faceId 始终指向原始三角形 */
export interface ClippedTriangle {
  faceId: number;
  meshId: string;
  verts: [ClipVertex, ClipVertex, ClipVertex];
}

/** 光栅化期间一个候选像素样本的完整追踪记录 */
export interface SampleTrace {
  /** 帧序号，每次渲染递增；旧帧解释必须显式标注 */
  frameId: number;
  px: number;
  py: number;
  faceId: number;
  meshId: string;
  /** 该样本来自裁剪后的第几个片段（同面号可能有多片） */
  clipPiece: number;
  /** 屏幕空间三个边函数值（像素中心代入） */
  edgeValues: [number, number, number];
  /** 屏幕空间重心坐标（边函数归一化），和为 1 */
  lambda: [number, number, number];
  /** 三个裁剪顶点的 w（透视除法前） */
  w: [number, number, number];
  /** 屏幕线性插值深度 z/w 再映射到 [0,1]，越小越近 */
  depth: number;
  /** 透视校正颜色 Σ(λ c / w) / Σ(λ / w)，线性 RGB */
  color: RGB;
  /** 该样本是否通过覆盖与绕序测试 */
  covered: boolean;
  /** 是否真正写入了深度/颜色缓冲 */
  wroteDepth: boolean;
  /** 未写入原因（被更近面遮挡 / 同深度面号更大 / 未覆盖） */
  rejectReason?: 'outside' | 'occluded' | 'tie-face';
  /** 遍历策略 */
  strategy: TraversalStrategy;
}

export type TraversalStrategy = 'direct-bbox' | 'tiled-bin';

/** 分块（bin）统计：固定屏块上的引用与测试计数 */
export interface TileStats {
  tileX: number;
  tileY: number;
  /** 首次分箱阶段写入的面引用条数（含跨块面在每个覆盖块各计一次） */
  binReferences: number;
  /** 块内实际执行的候选样本测试数 */
  candidateTests: number;
  /** 整块判定为全覆盖而省略逐样本覆盖判定的次数（面数） */
  fullCoverSkips: number;
  /** 块角边函数界排除整块的次数 */
  blockRejects: number;
}

/** 一帧渲染的完整可追踪产物 */
export interface FrameResult {
  frameId: number;
  width: number;
  height: number;
  /** 线性 RGB，长度 width*height，空白像素为背景色 */
  colorBuffer: Float32Array;
  /** 深度缓冲 [0,1]，未写像素为 1（最远） */
  depthBuffer: Float32Array;
  /** 每像素胜出面号，-1 表示背景 */
  faceIdBuffer: Int32Array;
  /** 裁剪片段总数（含被背面/退化剔除的统计前的合法片） */
  clippedPieceCount: number;
  /** 退化（面积为 0）被丢弃的片段数 */
  degenerateCount: number;
  /** 背面（屏幕空间顺时针）剔除片数 */
  backFaceCount: number;
  /** 实际写入深度的像素数 */
  depthWrites: number;
  /** 候选样本测试总数（边函数评估次数） */
  candidateTests: number;
  /** 分箱引用总数（仅 tiled-bin 策略有意义） */
  binReferences: number;
  /** 常驻数组峰值占用（字节），即缓冲+分箱结构 */
  residentBytes: number;
  strategy: TraversalStrategy;
  tileStats: TileStats[];
  /** 裁剪阶段每个原始面号产出的片段数（验证面号连续性用） */
  piecesPerFace: Map<number, number>;
  /** 渲染耗时（毫秒，performance.now 差值） */
  elapsedMs: number;
}

/** 单只眼的一次独立渲染产物（独立缓冲、独立裁剪片，绝不与其他眼共享） */
export interface EyeViewResult {
  frameId: number;
  viewIndex: number;
  eye: [number, number, number];
  strategy: TraversalStrategy;
  width: number;
  height: number;
  /** 该眼专属线性 RGB 缓冲 */
  colorBuffer: Float32Array;
  /** 该眼专属深度缓冲 [0,1] */
  depthBuffer: Float32Array;
  /** 该眼专属胜出面号，-1 为背景 */
  faceIdBuffer: Int32Array;
  /** 该眼专属裁剪屏幕片（不与别的眼共享片列表） */
  clippedPieceCount: number;
  degenerateCount: number;
  backFaceCount: number;
  depthWrites: number;
  candidateTests: number;
  binReferences: number;
  residentBytes: number;
  tileStats: TileStats[];
  piecesPerFace: Map<number, number>;
  /** 该眼的全部屏幕片段，供像素检查器在对应眼内重放 */
  pieces: import('./rasterizer').ScreenPiece[];
  faceMeshMap: Map<number, string>;
  elapsedMs: number;
}

/** 多视图一帧：N 只眼各自独立的渲染结果 + 整帧汇总 */
export interface MultiViewFrameResult {
  frameId: number;
  viewCount: number;
  /** 每只眼一个独立结果（顺序即视图号 0..N-1） */
  eyes: EyeViewResult[];
  /** 单眼分辨率（所有眼相同） */
  eyeWidth: number;
  eyeHeight: number;
  /** 整帧总耗时与逐眼耗时 */
  elapsedMs: number;
  totalDepthWrites: number;
  totalCandidateTests: number;
  totalClippedPieces: number;
}

/** IndexedDB 持久化的保存包 */
export interface SavedScene {
  id: string;
  name: string;
  savedAt: number;
  scene: Scene;
  /** 用户选中的像素坐标（随场景一起保存，重开后可重新解释） */
  selectedPixel?: { x: number; y: number };
  /** 保存时的帧序号 */
  frameId: number;
}
