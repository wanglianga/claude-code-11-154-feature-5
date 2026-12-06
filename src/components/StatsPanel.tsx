import React from 'react';
import type { FrameResult } from '../raster/types';
import { StatRow } from './controls';

export function StatsPanel({ frame }: { frame: FrameResult | null }): React.ReactElement {
  if (!frame) return <div className="inspector-empty">渲染后显示本帧管线计数。</div>;
  const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(2)} MiB`;
  return (
    <div className="stats">
      <StatRow label="候选样本测试（边函数评估）" value={frame.candidateTests.toLocaleString()} hint="两种策略该值不同，但最终覆盖一致" />
      <StatRow label="分箱引用数" value={frame.binReferences.toLocaleString()} hint="仅分块策略：跨块面在每个覆盖块各计一次" />
      <StatRow label="实际写深度像素" value={frame.depthWrites.toLocaleString()} />
      <StatRow label="常驻数组峰值" value={mb(frame.residentBytes)} hint="颜色/深度/面号缓冲 + 分箱结构" />
      <StatRow label="裁剪片段数" value={frame.clippedPieceCount} />
      <StatRow label="退化片丢弃 / 背面剔除" value={`${frame.degenerateCount} / ${frame.backFaceCount}`} />
      <StatRow label="有统计的屏块数" value={frame.tileStats.length} />
      <StatRow label="整块排除 / 全覆盖跳过" value={
        `${frame.tileStats.reduce((s, t) => s + t.blockRejects, 0)} / ${frame.tileStats.reduce((s, t) => s + t.fullCoverSkips, 0)}`
      } hint="块角边函数界带来的省测" />
      <StatRow label="渲染耗时" value={`${frame.elapsedMs.toFixed(2)} ms`} />
    </div>
  );
}
