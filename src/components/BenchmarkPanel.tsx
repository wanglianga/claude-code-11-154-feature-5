import React, { useState } from 'react';
import { renderFrame } from '../raster/rasterizer';
import { buildOverlapScene, buildScatteredScene } from '../raster/scenes';
import type { FrameResult, Scene, TraversalStrategy } from '../raster/types';

interface BenchRow {
  scene: string;
  strategy: TraversalStrategy;
  candidateTests: number;
  binReferences: number;
  depthWrites: number;
  residentBytes: number;
  elapsedMs: number;
}

/**
 * 规定基准：1024 方图，两个千面场景，同一相机，两种遍历策略，
 * 记录候选样本测试、分箱引用、实际写深度、常驻数组与耗时（不只报帧率）。
 */
export function BenchmarkPanel(): React.ReactElement {
  const [rows, setRows] = useState<BenchRow[]>([]);
  const [running, setRunning] = useState(false);

  const run = async (): Promise<void> => {
    setRunning(true);
    setRows([]);
    // 让按钮状态先绘制
    await new Promise((r) => setTimeout(r, 30));
    const scenes: Array<[string, Scene]> = [
      ['1000 分散小面', buildScatteredScene()],
      ['1000 斜细长面+大重叠', buildOverlapScene()],
    ];
    const out: BenchRow[] = [];
    for (const [name, scene] of scenes) {
      for (const strategy of ['direct-bbox', 'tiled-bin'] as TraversalStrategy[]) {
        const f: FrameResult = renderFrame(scene, strategy, 0);
        out.push({
          scene: name,
          strategy,
          candidateTests: f.candidateTests,
          binReferences: f.binReferences,
          depthWrites: f.depthWrites,
          residentBytes: f.residentBytes,
          elapsedMs: f.elapsedMs,
        });
        setRows([...out]);
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    setRunning(false);
  };

  return (
    <div className="bench">
      <button className="primary" onClick={run} disabled={running}>
        {running ? '基准运行中…' : '运行 1024 千面基准（同相机·两策略）'}
      </button>
      {rows.length > 0 && (
        <table className="bench-table">
          <thead>
            <tr>
              <th>场景</th><th>策略</th><th>候选测试</th><th>分箱引用</th>
              <th>写深度</th><th>常驻数组</th><th>耗时</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.scene}-${r.strategy}`}>
                <td>{r.scene}</td>
                <td>{r.strategy === 'direct-bbox' ? '直接扫框' : '分块'}</td>
                <td>{r.candidateTests.toLocaleString()}</td>
                <td>{r.binReferences.toLocaleString()}</td>
                <td>{r.depthWrites.toLocaleString()}</td>
                <td>{(r.residentBytes / 1024 / 1024).toFixed(2)} MiB</td>
                <td>{r.elapsedMs.toFixed(1)} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted">
        两场景使用完全相同的相机参数；分块策略用块角边函数界排除整块、跳过全覆盖块的逐样本判定，
        因此斜细长面场景的候选测试显著少于直接扫框，而写深度像素数一致。
        注意：1024 千面基准为纯 CPU 计算，直接扫框的重叠加压场景可能阻塞页面约 10 秒，属预期现象。
      </p>
    </div>
  );
}
