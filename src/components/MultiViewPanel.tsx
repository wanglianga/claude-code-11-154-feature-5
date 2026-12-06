import React, { useMemo } from 'react';
import type { MultiViewRig } from '../raster/multiview';
import {
  accountSharing,
  buildEyeCameras,
  convergenceProbe,
  reuseRules,
  validateRig,
} from '../raster/multiview';
import { NumberField, Section } from './controls';

interface Props {
  rig: MultiViewRig;
  quiltCols: number;
  onRigChange: (rig: MultiViewRig) => void;
  onQuiltColsChange: (cols: number) => void;
  onRender: () => void;
  onExportPng: (depth: boolean) => void;
  onExportMatrices: () => void;
  canRender: boolean;
}

const VERTEX_COUNT = 100_000;

export function MultiViewPanel(props: Props): React.ReactElement {
  const { rig, quiltCols } = props;
  const err = validateRig(rig);
  const eyes = useMemo(() => (err ? [] : buildEyeCameras(rig)), [rig, err]);
  const probe = useMemo(() => (err ? null : convergenceProbe(rig)), [rig, err]);
  const account32 = useMemo(() => accountSharing(VERTEX_COUNT, 32), []);
  const account1 = useMemo(() => accountSharing(VERTEX_COUNT, 1), []);
  const rules = reuseRules();

  const patch = (p: Partial<MultiViewRig>): void => props.onRigChange({ ...rig, ...p });

  return (
    <div className="editor">
      <Section title="平行轴多视图台（眼沿世界 X 等距，朝 −Z，不旋转会聚）">
        <div className="grid3">
          <NumberField label="视图数 1..32" value={rig.viewCount} step={1} min={1} max={32}
            onChange={(v) => patch({ viewCount: Math.max(1, Math.min(32, Math.round(v) || 1)) })} />
          <NumberField label="相邻眼距 >0" value={rig.eyeSpacing} step={0.1}
            onChange={(v) => patch({ eyeSpacing: v })} />
          <NumberField label="会合距离 d >0" value={rig.convergenceDistance} step={0.5}
            onChange={(v) => patch({ convergenceDistance: v })} />
          <NumberField label="近面 n >0" value={rig.near} step={0.1}
            onChange={(v) => patch({ near: v })} />
          <NumberField label="远面 f>n" value={rig.far} step={1}
            onChange={(v) => patch({ far: v })} />
          <NumberField label="垂直视场角°" value={rig.fovYDeg} step={1} min={1} max={170}
            onChange={(v) => patch({ fovYDeg: v })} />
        </div>
        {err && <p className="error-text">{err}，当前不会渲染。</p>}
        <div className="row-actions">
          <button className="primary" onClick={props.onRender} disabled={!props.canRender}>渲染多视图</button>
          <button onClick={() => props.onExportPng(false)} disabled={!props.canRender}>导出 quilt 颜色 PNG</button>
          <button onClick={() => props.onExportPng(true)} disabled={!props.canRender}>导出 quilt 深度 PNG</button>
          <button onClick={props.onExportMatrices} disabled={!props.canRender}>导出每眼矩阵+窗 JSON</button>
        </div>
        <p className="muted small">
          近面水平窗随眼平移 <span className="mono">−n·e/d</span>，垂直窗所有眼相同；每眼独立齐次裁剪、Z 与像素来源。
        </p>
      </Section>

      <Section title="quilt 排列（只改屏幕布局，不改相机定义）">
        <div className="grid3">
          <NumberField label="每行格数（列）" value={quiltCols} step={1} min={1} max={32}
            onChange={(v) => props.onQuiltColsChange(Math.max(1, Math.round(v) || 1))} />
        </div>
        <p className="muted small">
          两眼时可左右并排；任意视图数按视图号行主序排入 quilt。当前 {eyes.length} 眼 → 列 {quiltCols}，
          行 {Math.ceil(eyes.length / Math.max(1, quiltCols))}。
        </p>
      </Section>

      <Section title="投影公式算例：归一横坐标 NDC x（不靠眯眼）">
        {probe && (
          <>
            <table className="bench-table">
              <thead>
                <tr><th>眼 e</th><th>世界 z</th><th>NDC x</th></tr>
              </thead>
              <tbody>
                {probe.probes.map((p, i) => (
                  <tr key={i}>
                    <td>{p.eye}</td><td>{p.z}</td><td>{p.ndcX.toPrecision(6)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="validation-list">
              <li className={probe.sameAtConvergence ? 'pass' : 'fail'}>
                <b>{probe.sameAtConvergence ? '✓' : '✗'} z=−d 两眼同屏横坐标（与眼位无关）</b>
              </li>
              <li className={probe.oppositeSign ? 'pass' : 'fail'}>
                <b>{probe.oppositeSign ? '✓' : '✗'} z=−d/2 与 z=−2d 水平视差符号相反</b>
              </li>
              <li className={probe.farSmaller ? 'pass' : 'fail'}>
                <b>{probe.farSmaller ? '✓' : '✗'} 远物体（z=−2d）视差量绝对值更小</b>
              </li>
            </ul>
          </>
        )}
      </Section>

      <Section title={`十万顶点两种组织记账（${VERTEX_COUNT.toLocaleString()} 顶点）`}>
        <table className="bench-table">
          <thead>
            <tr><th>组织 / 眼数</th><th>模型变换次数</th><th>视图投影次数</th><th>世界数组字节</th></tr>
          </thead>
          <tbody>
            <tr>
              <td>逐视图重做模型 · 32 眼</td>
              <td>{account32.perViewRecompute.modelTransforms.toLocaleString()}</td>
              <td>{account32.perViewRecompute.viewProjectionTransforms.toLocaleString()}</td>
              <td>0（不驻留世界副本）</td>
            </tr>
            <tr>
              <td>物化共享世界 · 32 眼</td>
              <td>{account32.materializedWorld.modelTransforms.toLocaleString()}</td>
              <td>{account32.materializedWorld.viewProjectionTransforms.toLocaleString()}</td>
              <td>{account32.materializedWorld.worldArrayBytes.toLocaleString()}</td>
            </tr>
            <tr>
              <td>逐视图重做模型 · 1 眼</td>
              <td>{account1.perViewRecompute.modelTransforms.toLocaleString()}</td>
              <td>{account1.perViewRecompute.viewProjectionTransforms.toLocaleString()}</td>
              <td>0</td>
            </tr>
            <tr>
              <td>物化共享世界 · 1 眼</td>
              <td>{account1.materializedWorld.modelTransforms.toLocaleString()}</td>
              <td>{account1.materializedWorld.viewProjectionTransforms.toLocaleString()}</td>
              <td>{account1.materializedWorld.worldArrayBytes.toLocaleString()}</td>
            </tr>
          </tbody>
        </table>
        <p className="muted small">
          本工程只交付<b>一种</b>组织：逐视图重做模型→世界（少驻留、模型改后无需同步世界副本），
          上表同时列出另一种组织的账以便对照。屏幕输出缓存不是共享几何，不计入可复用数据。
        </p>
        <div className="reuse-rules">
          {rules.map((r) => (
            <div key={r.change} className="trace-card">
              <b>{r.change}</b>
              <div className="muted small">可复用：{r.reusable.join('；')}</div>
              <div className="muted small">必须重算：{r.mustRedo.join('；')}</div>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
