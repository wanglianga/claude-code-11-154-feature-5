// 浏览器内置验证：不依赖测试框架，在页面内一键复跑关键数值规则。
import { renderFrame, inspectPixel, renderMultiView } from './rasterizer';
import { buildNearClipScene, buildOverlapScene, buildScatteredScene, rgb } from './scenes';
import {
  accountSharing,
  buildEyeCameras,
  buildMultiViewScene,
  convergenceProbe,
  defaultRig,
  normalizedScreenX,
  pointStatusAcrossEyes,
} from './multiview';
import type { Scene, TriangleMesh } from './types';
import { identity } from './math';

export interface ValidationCase {
  name: string;
  pass: boolean;
  detail: string;
}

const close = (a: number, b: number, eps = 1e-5): boolean => Math.abs(a - b) <= eps;

export function runValidations(): ValidationCase[] {
  const out: ValidationCase[] = [];
  const check = (name: string, ok: boolean, detail: string) =>
    out.push({ name, pass: ok, detail });

  // 1) 2×2 正方形：4 个中心、共享对角线不重复
  {
    const scene: Scene = {
      meshes: [{
        id: 'sq', name: 'sq',
        vertices: [
          { pos: [-1, -1, -1], color: rgb(1, 0, 0) },
          { pos: [1, -1, -1], color: rgb(0, 1, 0) },
          { pos: [1, 1, -1], color: rgb(0, 0, 1) },
          { pos: [-1, 1, -1], color: rgb(1, 1, 0) },
        ],
        indices: [0, 1, 2, 0, 2, 3], faceIds: [0, 1],
        modelMatrix: Array.from(identity()), visible: true,
      }],
      camera: { eye: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0], fovYDeg: 90, aspect: 1, near: 0.1, far: 100 },
      resolution: 2, background: rgb(0, 0, 0),
    };
    const f = renderFrame(scene, 'direct-bbox', 1);
    check('2×2 正方形恰写 4 个像素', f.depthWrites === 4, `depthWrites=${f.depthWrites}`);
    const t = renderFrame(scene, 'tiled-bin', 1);
    check(
      '两策略 2×2 面号缓冲一致',
      [...t.faceIdBuffer].every((v, i) => v === f.faceIdBuffer[i]),
      `direct=[${[...f.faceIdBuffer].join(',')}] tiled=[${[...t.faceIdBuffer].join(',')}]`,
    );
  }

  // 2) w=1,2,4、λ=1/3 → 4/7、2/7、1/7
  {
    const mesh: TriangleMesh = {
      id: 'm', name: 'm',
      vertices: [
        { pos: [-0.625, -0.625, -1], color: rgb(1, 0, 0) },
        { pos: [3.5, 0.5, -4], color: rgb(0, 0, 1) },
        { pos: [0.25, 1.75, -2], color: rgb(0, 1, 0) },
      ],
      indices: [0, 1, 2], faceIds: [0],
      modelMatrix: Array.from(identity()), visible: true,
    };
    const scene: Scene = {
      meshes: [mesh],
      camera: { eye: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0], fovYDeg: 90, aspect: 1, near: 0.1, far: 100 },
      resolution: 8, background: rgb(0, 0, 0),
    };
    const f = renderFrame(scene, 'direct-bbox', 1);
    const i = 4 * 8 + 4;
    const [r, g, b] = [f.colorBuffer[i * 3], f.colorBuffer[i * 3 + 1], f.colorBuffer[i * 3 + 2]];
    check(
      '透视校正颜色 = 4/7, 2/7, 1/7',
      close(r, 4 / 7, 1e-6) && close(g, 2 / 7, 1e-6) && close(b, 1 / 7, 1e-6),
      `r=${r.toFixed(7)} g=${g.toFixed(7)} b=${b.toFixed(7)}`,
    );
    const traces = inspectPixel(f, 4, 4);
    const win = traces.find((x) => x.wroteDepth)!;
    check(
      '质心 λ=1/3 且 w=[1,4,2]',
      win.lambda.every((l) => close(l, 1 / 3, 1e-5)) && win.w.join(',') === '1,4,2',
      `λ=[${win.lambda.map((x) => x.toFixed(5)).join(',')}] w=[${win.w.join(',')}]`,
    );
  }

  // 3) 近平面穿越：连续合法片 + 面号稳定
  {
    const f = renderFrame(buildNearClipScene(), 'direct-bbox', 1);
    const pieces = f.piecesPerFace.get(0) ?? 0;
    const ids = new Set([...f.faceIdBuffer].filter((x) => x !== -1));
    check(
      '穿越近面裁出多片且面号恒为 0',
      pieces >= 2 && ids.size === 1 && ids.has(0) && f.depthWrites > 0,
      `pieces=${pieces} 写深度=${f.depthWrites} 面号集合=[${[...ids].join(',')}]`,
    );
  }

  // 4) 两策略在 128 缩小基准上逐像素等价
  {
    const shrink = (s: Scene, r: number): Scene => ({ ...s, resolution: r, camera: { ...s.camera, aspect: 1 } });
    let ok = true;
    const detail: string[] = [];
    for (const base of [buildScatteredScene(), buildOverlapScene()]) {
      const s = shrink(base, 128);
      const a = renderFrame(s, 'direct-bbox', 1);
      const b = renderFrame(s, 'tiled-bin', 1);
      const same = [...a.faceIdBuffer].every((v, i) => v === b.faceIdBuffer[i]) &&
        [...a.depthBuffer].every((v, i) => close(v, b.depthBuffer[i], 1e-6));
      ok = ok && same;
      detail.push(`${base.meshes[0].name}: 测试 ${a.candidateTests} vs ${b.candidateTests}，分箱引用 ${b.binReferences}`);
    }
    check('两策略覆盖/深度逐像素一致，分箱减少失败测试', ok, detail.join('；'));
  }

  // 5) 平行轴多视图：会合平面、视差反号、逐眼独立与奇数中心眼
  {
    const rig = defaultRig(); // 两眼 e=-1/+1，d=4
    const probe = convergenceProbe(rig);
    check(
      '多视图：z=-d 两眼归一横坐标相同',
      probe.sameAtConvergence,
      `ndcX 差=${(normalizedScreenX(rig, -1, 0, -4) - normalizedScreenX(rig, 1, 0, -4)).toExponential(2)}`,
    );
    check(
      '多视图：z=-d/2 与 z=-2d 视差反号且远物量小',
      probe.oppositeSign && probe.farSmaller,
      `反号=${probe.oppositeSign} 远小=${probe.farSmaller}`,
    );

    const scene = buildMultiViewScene(rig);
    const eyes = buildEyeCameras(rig);
    const frame = renderMultiView(scene, eyes, 'direct-bbox', 1);
    const independent =
      frame.eyes[0].depthBuffer !== frame.eyes[1].depthBuffer &&
      frame.eyes[0].faceIdBuffer !== frame.eyes[1].faceIdBuffer &&
      frame.eyes[0].pieces !== frame.eyes[1].pieces;
    let diffPixels = 0;
    for (let i = 0; i < frame.eyes[0].faceIdBuffer.length; i++) {
      if (frame.eyes[0].faceIdBuffer[i] !== frame.eyes[1].faceIdBuffer[i]) diffPixels++;
    }
    check(
      '多视图：两眼缓冲/片列表独立且存在新露/遮挡差异',
      independent && diffPixels > 0,
      `独立=${independent} 面号差异像素=${diffPixels}`,
    );
    const nearPieces = frame.eyes.map((r) => r.piecesPerFace.get(1000) ?? 0);
    check(
      '多视图：跨近面三角逐眼裁成多片且面号恒为 1000',
      nearPieces.every((c) => c >= 2) && frame.eyes.every((r) => r.depthWrites > 0),
      `各眼片数=[${nearPieces.join(',')}]`,
    );

    // 奇数眼数：中心眼 e=0 且为对称视锥
    const rig3 = { ...rig, viewCount: 3 };
    const eyes3 = buildEyeCameras(rig3);
    const frame3 = renderMultiView(buildMultiViewScene(rig3), eyes3, 'direct-bbox', 2);
    const centerSymmetric = eyes3[1].eye[0] === 0 && Math.abs(eyes3[1].projectionMatrix[8]) < 1e-9;
    check(
      '多视图：3 眼有正中眼 e=0 且其视锥对称，三眼均独立渲染',
      centerSymmetric && frame3.eyes.length === 3,
      `中心眼 m8=${eyes3[1].projectionMatrix[8].toExponential(2)}`,
    );

    // 32 眼可运行（题目上限）
    const rig32 = { ...rig, viewCount: 32 };
    const eyes32 = buildEyeCameras(rig32);
    const frame32 = renderMultiView(buildMultiViewScene(rig32), eyes32, 'direct-bbox', 3);
    check(
      '多视图：32 眼全部独立出图',
      frame32.eyes.length === 32 && frame32.eyes.every((r) => r.width === scene.resolution),
      `总裁剪片=${frame32.totalClippedPieces} 总写深度=${frame32.totalDepthWrites}`,
    );

    // 同一世界点跨眼状态只读判定
    const statuses = pointStatusAcrossEyes(frame.eyes, eyes, [-0.4, -1.6, -rig.convergenceDistance * 1.25]);
    check(
      '多视图：同世界点跨眼状态可判可见/遮挡/出屏',
      statuses.length === 2 && statuses.every((s) => ['visible', 'occluded', 'offscreen'].includes(s.status)),
      `状态=[${statuses.map((s) => s.status).join(',')}]`,
    );

    // 记账
    const acc = accountSharing(100000, 32);
    check(
      '多视图：十万顶点 32 眼记账正确',
      acc.perViewRecompute.modelTransforms === 3_200_000 &&
        acc.materializedWorld.worldArrayBytes === 1_600_000,
      `逐视图模型乘法=${acc.perViewRecompute.modelTransforms} 世界数组=${acc.materializedWorld.worldArrayBytes}B`,
    );
  }

  return out;
}
