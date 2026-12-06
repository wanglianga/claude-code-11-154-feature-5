// 纯 Node 性能核查（不涉及 DOM）：node --experimental-strip-types scripts/perf-check.ts
import { renderFrame, renderMultiView } from '../src/raster/rasterizer.ts';
import { buildScatteredScene, buildOverlapScene, buildNearClipScene } from '../src/raster/scenes.ts';
import {
  accountSharing,
  buildEyeCameras,
  buildMultiViewScene,
  defaultRig,
} from '../src/raster/multiview.ts';
import { identity } from '../src/raster/math.ts';

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

for (const [name, build] of [
  ['1000 分散小面', buildScatteredScene],
  ['1000 斜细长面+大重叠', buildOverlapScene],
] as const) {
  const scene = build();
  console.log(`\n== ${name}（${scene.resolution}×${scene.resolution}，面数 ${scene.meshes[0].faceIds!.length}）==`);
  for (const strategy of ['direct-bbox', 'tiled-bin'] as const) {
    const f = renderFrame(scene, strategy, 1);
    console.log(
      strategy.padEnd(11),
      `耗时 ${f.elapsedMs.toFixed(1).padStart(7)} ms | 候选测试 ${fmt(f.candidateTests).padStart(12)} |`,
      `分箱引用 ${fmt(f.binReferences).padStart(10)} | 写深度 ${fmt(f.depthWrites).padStart(9)} |`,
      `整块排除 ${fmt(f.tileStats.reduce((s, t) => s + t.blockRejects, 0)).padStart(8)} |`,
      `常驻 ${(f.residentBytes / 1048576).toFixed(2)} MiB`,
    );
  }
  // 等价性核查
  const a = renderFrame(scene, 'direct-bbox', 2);
  const b = renderFrame(scene, 'tiled-bin', 2);
  let mismatch = 0;
  for (let i = 0; i < a.faceIdBuffer.length; i++) if (a.faceIdBuffer[i] !== b.faceIdBuffer[i]) mismatch++;
  console.log('两策略面号缓冲不一致像素数:', mismatch, '| 写深度差:', Math.abs(a.depthWrites - b.depthWrites));
}

const near = buildNearClipScene();
const fn = renderFrame(near, 'direct-bbox', 3);
console.log('\n== 穿越近面 ==');
console.log('面 0 裁剪片段数:', fn.piecesPerFace.get(0), '| 写深度:', fn.depthWrites, '| 退化/背面:', fn.degenerateCount, '/', fn.backFaceCount);

// ---- 平行轴多视图：十万顶点 × 32 眼 / 单眼的记账与实测 ----
function buildHugeGridScene(vertexTarget: number, rig: ReturnType<typeof defaultRig>) {
  // 规则三角网格，顶点数约等于 vertexTarget（(cols+1)² ≈ vertexTarget）
  const cols = Math.max(1, Math.ceil(Math.sqrt(vertexTarget)) - 1);
  const rows = cols;
  const vertices = [];
  const indices = [];
  const span = 6;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const x = (c / cols - 0.5) * span;
      const y = (r / rows - 0.5) * span;
      const z = -rig.convergenceDistance + Math.sin(c * 0.3) * Math.cos(r * 0.3) * 0.6;
      vertices.push({ pos: [x, y, z], color: { r: 0.4, g: 0.6, b: 0.8 } });
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = r * (cols + 1) + c;
      const b = a + 1;
      const d0 = a + cols + 1;
      const e = d0 + 1;
      indices.push(a, b, e, a, e, d0);
    }
  }
  const scene = buildMultiViewScene(rig);
  scene.meshes = [{
    id: 'huge-grid', name: `十万顶点网格(${vertices.length}顶点)`,
    vertices, indices,
    faceIds: indices.filter((_, i) => i % 3 === 0).map((_, i) => i),
    modelMatrix: Array.from(identity()),
    visible: true,
  }];
  return { scene, vertexCount: vertices.length };
}

console.log('\n== 平行轴多视图：十万顶点记账（两种组织） ==');
for (const views of [32, 1]) {
  const acc = accountSharing(100000, views);
  console.log(`\n[${views} 眼] 逐视图重做模型：模型乘法 ${fmt(acc.perViewRecompute.modelTransforms)} | 视图投影 ${fmt(acc.perViewRecompute.viewProjectionTransforms)} | 世界数组 ${acc.perViewRecompute.worldArrayBytes} B`);
  console.log(`[${views} 眼] 物化共享世界：模型乘法 ${fmt(acc.materializedWorld.modelTransforms)} | 视图投影 ${fmt(acc.materializedWorld.viewProjectionTransforms)} | 世界数组 ${fmt(acc.materializedWorld.worldArrayBytes)} B（10万顶点×16B）`);
}

const rig = defaultRig();
const { scene: hugeScene, vertexCount } = buildHugeGridScene(100000, rig);
console.log(`\n== 多视图实测（每眼 ${hugeScene.resolution}px，网格实际顶点 ${fmt(vertexCount)}） ==`);
for (const views of [32, 1]) {
  const r = { ...rig, viewCount: views };
  const eyes = buildEyeCameras(r);
  const f = renderMultiView(hugeScene, eyes, 'direct-bbox', 10 + views, { keepPieces: false });
  console.log(
    `${String(views).padStart(2)} 眼：总耗时 ${f.elapsedMs.toFixed(1).padStart(8)} ms | 总裁剪片 ${fmt(f.totalClippedPieces).padStart(9)} |`,
    `总候选测试 ${fmt(f.totalCandidateTests).padStart(12)} | 总写深度 ${fmt(f.totalDepthWrites).padStart(10)}`,
  );
}
console.log('\n复用边界：只改眼距 → 世界坐标/模型乘法全复用，重算各眼视图投影/裁剪/深度；');
console.log('只改一个物体模型矩阵 → 眼台矩阵全复用，仅重算该物体模型乘法与全部眼对它的投影/仲裁。屏幕缓存不是共享几何。');
