import { describe, expect, it } from 'vitest';
import {
  accountSharing,
  buildEyeCameras,
  buildMultiViewScene,
  convergenceProbe,
  defaultRig,
  eyeX,
  normalizedScreenX,
  pixelToWorldRay,
  pointStatusAcrossEyes,
  projectWorldPoint,
  unprojectAtWorldZ,
  validateRig,
} from './multiview';
import { renderMultiView } from './rasterizer';
import { frustumMatrix, invertMat4, multiply } from './math';
import {
  locateQuiltPixel,
  quiltLayout,
} from './display';
import type { MultiViewRig } from './multiview';

const close = (a: number, b: number, eps = 1e-5): boolean => Math.abs(a - b) <= eps;

function rig2(): MultiViewRig {
  // 默认：两眼 e=-1、+1，d=4，n=0.5，fovY=60
  return defaultRig();
}

describe('平行轴台参数与眼位', () => {
  it('视图数限定 1..32 整数，眼距/d/近远为正', () => {
    expect(validateRig({ ...rig2(), viewCount: 0 })).not.toBe('');
    expect(validateRig({ ...rig2(), viewCount: 33 })).not.toBe('');
    expect(validateRig({ ...rig2(), viewCount: 1.5 })).not.toBe('');
    expect(validateRig({ ...rig2(), eyeSpacing: 0 })).not.toBe('');
    expect(validateRig({ ...rig2(), convergenceDistance: -1 })).not.toBe('');
    expect(validateRig({ ...rig2(), far: 0.1 })).not.toBe('');
    expect(validateRig(rig2())).toBe('');
  });

  it('眼沿世界 X 等距、关于中心对称；奇数眼有正中眼 e=0', () => {
    const r3: MultiViewRig = { ...rig2(), viewCount: 3, eyeSpacing: 2 };
    expect([eyeX(r3, 0), eyeX(r3, 1), eyeX(r3, 2)]).toEqual([-2, 0, 2]);
    const eyes = buildEyeCameras(r3);
    expect(eyes[1].eye[0]).toBe(0);
    // 中心眼水平窗平移为 0 => 对称视锥，投影矩阵 m8=0
    expect(eyes[1].projectionMatrix[8]).toBeCloseTo(0, 9);
    // 所有眼朝向相同（朝 -Z），视图旋转部分一致，仅平移不同
    for (let i = 0; i < 3; i++) {
      for (const k of [0, 1, 2, 4, 5, 6, 8, 9, 10]) {
        expect(eyes[i].viewMatrix[k]).toBeCloseTo(eyes[1].viewMatrix[k], 9);
      }
    }
  });

  it('垂直窗所有眼完全相同，水平窗随眼平移 -n·e/d', () => {
    const eyes = buildEyeCameras(rig2());
    const n = rig2().near;
    const d = rig2().convergenceDistance;
    expect(eyes[0].window.bottom).toBeCloseTo(eyes[1].window.bottom, 12);
    expect(eyes[0].window.top).toBeCloseTo(eyes[1].window.top, 12);
    for (const e of eyes) {
      const shift = (-n * e.eye[0]) / d;
      const halfW = (e.window.right - e.window.left) / 2;
      expect(e.window.left - (-halfW)).toBeCloseTo(shift, 10);
      expect(e.window.right - halfW).toBeCloseTo(shift, 10);
    }
  });
});

describe('投影公式算例：e=-1/1、d=4、世界 x=0', () => {
  it('z=-4 两眼归一横坐标相同（与眼位无关）', () => {
    const rig = rig2();
    const a = normalizedScreenX(rig, -1, 0, -4);
    const b = normalizedScreenX(rig, 1, 0, -4);
    expect(close(a, 0, 1e-9)).toBe(true);
    expect(close(b, 0, 1e-9)).toBe(true);
  });

  it('z=-2 与 z=-8 视差符号相反，且远物体量更小', () => {
    const rig = rig2();
    const probe = convergenceProbe(rig);
    expect(probe.sameAtConvergence).toBe(true);
    expect(probe.oppositeSign).toBe(true);
    expect(probe.farSmaller).toBe(true);
    const nearParallax = Math.abs(
      normalizedScreenX(rig, 1, 0, -2) - normalizedScreenX(rig, -1, 0, -2),
    );
    const farParallax = Math.abs(
      normalizedScreenX(rig, 1, 0, -8) - normalizedScreenX(rig, -1, 0, -8),
    );
    expect(farParallax).toBeLessThan(nearParallax);
  });

  it('off-axis 投影矩阵与公式逐点一致', () => {
    const rig = rig2();
    const eyes = buildEyeCameras(rig);
    for (const eye of eyes) {
      const mvp = multiply(
        new Float32Array(eye.projectionMatrix),
        new Float32Array(eye.viewMatrix),
      );
      for (const z of [-4, -2, -8]) {
        // transformPoint 手算：世界 (0,0,z)
        const cx = 0, cy = 0, cz = z;
        const clip = [
          mvp[0] * cx + mvp[4] * cy + mvp[8] * cz + mvp[12],
          mvp[1] * cx + mvp[5] * cy + mvp[9] * cz + mvp[13],
          mvp[2] * cx + mvp[6] * cy + mvp[10] * cz + mvp[14],
          mvp[3] * cx + mvp[7] * cy + mvp[11] * cz + mvp[15],
        ];
        const ndcX = clip[0] / clip[3];
        expect(close(ndcX, normalizedScreenX(rig, eye.eye[0], 0, z), 1e-7)).toBe(true);
      }
    }
  });
});

describe('逐眼独立渲染：不共享深度/裁剪片', () => {
  it('每眼缓冲与片列表是独立对象，会合平面中心像素列一致而两侧存在视差差异', () => {
    const rig = rig2();
    const scene = buildMultiViewScene(rig);
    const eyes = buildEyeCameras(rig);
    const frame = renderMultiView(scene, eyes, 'direct-bbox', 1);
    expect(frame.eyes).toHaveLength(2);
    // 独立缓冲
    expect(frame.eyes[0].depthBuffer).not.toBe(frame.eyes[1].depthBuffer);
    expect(frame.eyes[0].faceIdBuffer).not.toBe(frame.eyes[1].faceIdBuffer);
    expect(frame.eyes[0].pieces).not.toBe(frame.eyes[1].pieces);
    // 参考平面中心世界点 (0,0,-d) 在两眼落同一像素列
    const size = frame.eyeWidth;
    for (const eye of eyes) {
      const p = projectWorldPoint(eye, [0, 0, -rig.convergenceDistance], size);
      expect(p.ndc[0]).toBeCloseTo(0, 6);
      // NDC x=0 -> 连续屏幕坐标 = size/2，整数像素列 = floor(size/2)
      expect(p.pixel?.x).toBe(Math.floor(size / 2));
    }
    // 两眼面号缓冲不是逐像素相同（新露/遮挡差异确实存在）
    let differ = 0;
    const a = frame.eyes[0].faceIdBuffer;
    const b = frame.eyes[1].faceIdBuffer;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) differ++;
    expect(differ).toBeGreaterThan(0);
  });

  it('跨近面三角在每眼独立裁剪出多片，面号恒为 1000，且两眼都有像素写入', () => {
    const rig = rig2();
    const scene = buildMultiViewScene(rig);
    const eyes = buildEyeCameras(rig);
    const frame = renderMultiView(scene, eyes, 'direct-bbox', 2);
    for (const r of frame.eyes) {
      // 同一面被近平面切成多片，但片都带同一稳定面号 1000
      expect((r.piecesPerFace.get(1000) ?? 0)).toBeGreaterThanOrEqual(2);
      expect(r.depthWrites).toBeGreaterThan(0);
      const ids = new Set<number>();
      for (const id of r.faceIdBuffer) if (id !== -1) ids.add(id);
      expect(ids.has(1000)).toBe(true);
    }
    // 两眼片列表彼此独立（不是同一数组）
    expect(frame.eyes[0].pieces).not.toBe(frame.eyes[1].pieces);
  });

  it('分块与直接扫框在每眼逐像素一致', () => {
    const rig = rig2();
    const scene = buildMultiViewScene(rig);
    const eyes = buildEyeCameras(rig);
    const d = renderMultiView(scene, eyes, 'direct-bbox', 3);
    const t = renderMultiView(scene, eyes, 'tiled-bin', 3);
    for (let k = 0; k < eyes.length; k++) {
      for (let i = 0; i < d.eyes[k].faceIdBuffer.length; i++) {
        expect(t.eyes[k].faceIdBuffer[i]).toBe(d.eyes[k].faceIdBuffer[i]);
        expect(t.eyes[k].depthBuffer[i]).toBeCloseTo(d.eyes[k].depthBuffer[i], 6);
      }
    }
  });
});

describe('世界射线与跨眼状态', () => {
  it('中心眼中心像素射线与反投影在 z=-d 处回到世界原点附近（投影-反投影闭环）', () => {
    const r3: MultiViewRig = { ...rig2(), viewCount: 3 };
    const eyes = buildEyeCameras(r3);
    const size = 64;
    const center = pixelToWorldRay(eyes[1], 31, 31, size, size);
    // 中心眼在原点，中心像素射线应近似沿 -Z（方向 x/y 分量很小、z 分量为负）
    expect(Math.abs(center.dir[0])).toBeLessThan(0.02);
    expect(Math.abs(center.dir[1])).toBeLessThan(0.02);
    expect(center.dir[2]).toBeLessThan(0);
    const wp = unprojectAtWorldZ(eyes[1], 31, 31, size, size, -r3.convergenceDistance);
    // 像素 31 的样本中心在屏幕中心左侧（NDC=-1/64），故世界 x 为小负值而非严格 0
    const ndc = ((31.5 / size) * 2 - 1);
    const halfW = r3.near * Math.tan((r3.fovYDeg * Math.PI) / 360) * r3.aspect;
    const expectedX = ndc * halfW * (r3.convergenceDistance / r3.near);
    expect(wp[0]).toBeCloseTo(expectedX, 4);
    expect(wp[1]).toBeCloseTo(expectedX, 4);
    expect(wp[2]).toBeCloseTo(-r3.convergenceDistance, 5);
    // 闭环：把反投影世界点重新投回该眼，应落在原像素
    const back = projectWorldPoint(eyes[1], wp, size);
    expect(back.pixel?.x).toBe(31);
    expect(back.pixel?.y).toBe(31);
  });

  it('逆矩阵 × 矩阵 = 单位阵', () => {
    const eyes = buildEyeCameras(rig2());
    const mvp = multiply(
      new Float32Array(eyes[0].projectionMatrix),
      new Float32Array(eyes[0].viewMatrix),
    );
    const inv = invertMat4(mvp);
    const prod = multiply(mvp, inv);
    for (let i = 0; i < 16; i++) {
      expect(prod[i]).toBeCloseTo(i % 5 === 0 ? 1 : 0, 5);
    }
  });

  it('同一世界点跨眼状态返回合法枚举且判定只读、不修改缓冲', () => {
    const rig = rig2();
    const scene = buildMultiViewScene(rig);
    const eyes = buildEyeCameras(rig);
    const frame = renderMultiView(scene, eyes, 'direct-bbox', 4);
    const before = Array.from(frame.eyes[0].faceIdBuffer);
    // 在后被挡块深度上扫描一片区域，拿到跨眼状态（具体可见/遮挡差异由下方新露区域用例保证）
    const statuses = pointStatusAcrossEyes(
      frame.eyes, eyes, [-0.4, -1.7, -rig.convergenceDistance * 1.25],
    );
    expect(statuses).toHaveLength(2);
    for (const s of statuses) {
      expect(['visible', 'occluded', 'offscreen']).toContain(s.status);
      expect(s.eye).toHaveLength(3);
    }
    // 只读判定：缓冲不变
    expect(Array.from(frame.eyes[0].faceIdBuffer)).toEqual(before);
  });

  it('两块前后相错的面产生单眼新露区域：存在一眼可见、另一眼被挡的世界点', () => {
    const rig = rig2();
    const scene = buildMultiViewScene(rig);
    const eyes = buildEyeCameras(rig);
    const frame = renderMultiView(scene, eyes, 'direct-bbox', 6);
    const zBack = -rig.convergenceDistance * 1.25;
    let monocularReveal = 0;
    for (let gx = -1.15; gx <= 0.55; gx += 0.05) {
      for (let gy = -2.3; gy <= -1.1; gy += 0.05) {
        const s = pointStatusAcrossEyes(frame.eyes, eyes, [+gx.toFixed(3), +gy.toFixed(3), zBack]);
        const st = s.map((x) => x.status).join('/');
        if (st === 'visible/occluded' || st === 'occluded/visible') monocularReveal++;
      }
    }
    expect(monocularReveal).toBeGreaterThan(0);
  });

  it('参考平面上的点在所有视图落同一像素列', () => {
    const rig3: MultiViewRig = { ...rig2(), viewCount: 4, eyeSpacing: 1.5 };
    const scene = buildMultiViewScene(rig3);
    const eyes = buildEyeCameras(rig3);
    const frame = renderMultiView(scene, eyes, 'direct-bbox', 7);
    const cols = new Set<number>();
    for (const eye of eyes) {
      const p = projectWorldPoint(eye, [0, 1.85, -rig3.convergenceDistance], frame.eyeWidth);
      expect(p.ndc[0]).toBeCloseTo(0, 6);
      if (p.pixel) cols.add(p.pixel.x);
    }
    expect(cols.size).toBe(1); // 四眼同列
  });
});

describe('quilt 合成与像素反解', () => {
  it('布局按视图号行主序，点击像素可反解眼号与眼内左下坐标', () => {
    const rig: MultiViewRig = { ...rig2(), viewCount: 5 };
    const scene = buildMultiViewScene(rig);
    const eyes = buildEyeCameras(rig);
    const frame = renderMultiView(scene, eyes, 'direct-bbox', 5);
    const layout = quiltLayout(5, frame.eyeWidth, 3); // 3 列 2 行
    expect(layout.cols).toBe(3);
    expect(layout.rows).toBe(2);
    expect(layout.width).toBe(3 * frame.eyeWidth);
    // 注：multiViewColorToImageData 依赖浏览器 ImageData，仅在 UI/浏览器验证中覆盖
    const s = frame.eyeWidth;
    const loc = locateQuiltPixel(layout, 0, s); // 眼 3 格内左上（眼内左下原点的顶角 py=s-1）
    expect(loc?.viewIndex).toBe(3);
    expect(loc?.px).toBe(0);
    expect(loc?.py).toBe(s - 1);
    // 尾行空格返回 null
    expect(locateQuiltPixel(layout, layout.width - 1, layout.height - 1)).toBeNull();
  });
});

describe('十万顶点记账与复用边界', () => {
  it('32 眼/单眼的模型变换、视图投影与世界数组字节计数正确', () => {
    const a32 = accountSharing(100000, 32);
    expect(a32.perViewRecompute.modelTransforms).toBe(3_200_000);
    expect(a32.perViewRecompute.viewProjectionTransforms).toBe(3_200_000);
    expect(a32.perViewRecompute.worldArrayBytes).toBe(0);
    expect(a32.materializedWorld.modelTransforms).toBe(100_000);
    expect(a32.materializedWorld.viewProjectionTransforms).toBe(3_200_000);
    expect(a32.materializedWorld.worldArrayBytes).toBe(100_000 * 16);
    const a1 = accountSharing(100000, 1);
    expect(a1.perViewRecompute.modelTransforms).toBe(100_000);
    expect(a1.materializedWorld.worldArrayBytes).toBe(100_000 * 16);
  });

  it('frustumMatrix 拒绝非法窗与近远', () => {
    expect(() => frustumMatrix(1, 0, -1, 1, 0.5, 10)).toThrow(); // r<l
    expect(() => frustumMatrix(-1, 1, -1, 1, 0, 10)).toThrow(); // n=0
  });
});
