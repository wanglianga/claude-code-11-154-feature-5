import React from 'react';
import type { PerspectiveCamera, Scene, TriangleMesh } from '../raster/types';
import { addTriangle, removeTriangle, rgb } from '../raster/scenes';
import { composeModelMatrix } from '../raster/rasterizer';
import { NumberField, Section } from './controls';

interface Props {
  scene: Scene;
  selectedMesh: string;
  onSelectMesh: (id: string) => void;
  onSceneChange: (s: Scene) => void;
}

const deg = (r: number): number => (r * 180) / Math.PI;
const rad = (d: number): number => (d * Math.PI) / 180;

/** 从列主序模型矩阵反解不出唯一欧拉角，因此编辑器另存平移/旋转/缩放草稿 */
interface TransformDraft {
  t: [number, number, number];
  rDeg: [number, number, number];
  s: [number, number, number];
}

const drafts = new Map<string, TransformDraft>();

function draftFor(mesh: TriangleMesh): TransformDraft {
  let d = drafts.get(mesh.id);
  if (!d) {
    d = { t: [0, 0, 0], rDeg: [0, 0, 0], s: [1, 1, 1] };
    drafts.set(mesh.id, d);
  }
  return d;
}

export function SceneEditor({ scene, selectedMesh, onSelectMesh, onSceneChange }: Props): React.ReactElement {
  const cam = scene.camera;
  const nearInvalid = !(cam.near > 0 && cam.far > cam.near);

  const patchCam = (patch: Partial<PerspectiveCamera>): void => {
    onSceneChange({ ...scene, camera: { ...cam, ...patch } });
  };

  const mesh = scene.meshes.find((m) => m.id === selectedMesh) ?? scene.meshes[0];

  const updateMesh = (next: TriangleMesh): void => {
    onSceneChange({
      ...scene,
      meshes: scene.meshes.map((m) => (m.id === next.id ? next : m)),
    });
  };

  const applyTransform = (patch: Partial<TransformDraft>): void => {
    if (!mesh) return;
    const d = { ...draftFor(mesh), ...patch };
    drafts.set(mesh.id, d);
    updateMesh({
      ...mesh,
      modelMatrix: composeModelMatrix(d.t, d.rDeg.map(rad) as [number, number, number], d.s),
    });
  };

  return (
    <div className="editor">
      <Section title="透视相机（面向 −Z）">
        <div className="grid3">
          {(['eye', 'target'] as const).map((key) => (
            <React.Fragment key={key}>
              <NumberField label={`${key} X`} value={cam[key][0]} onChange={(v) => {
                const v3: [number, number, number] = [v, cam[key][1], cam[key][2]];
                patchCam({ [key]: v3 } as Partial<PerspectiveCamera>);
              }} />
              <NumberField label={`${key} Y`} value={cam[key][1]} onChange={(v) => {
                const v3: [number, number, number] = [cam[key][0], v, cam[key][2]];
                patchCam({ [key]: v3 } as Partial<PerspectiveCamera>);
              }} />
              <NumberField label={`${key} Z`} value={cam[key][2]} onChange={(v) => {
                const v3: [number, number, number] = [cam[key][0], cam[key][1], v];
                patchCam({ [key]: v3 } as Partial<PerspectiveCamera>);
              }} />
            </React.Fragment>
          ))}
        </div>
        <div className="grid3">
          <NumberField label="垂直视场角°" value={cam.fovYDeg} step={1} min={1} max={170}
            onChange={(v) => patchCam({ fovYDeg: v })} />
          <NumberField label="近 n" value={cam.near} step={0.1} invalid={nearInvalid}
            onChange={(v) => patchCam({ near: v })} />
          <NumberField label="远 f" value={cam.far} step={1} invalid={nearInvalid}
            onChange={(v) => patchCam({ far: v })} />
        </div>
        {nearInvalid && <p className="error-text">近远配置非法：必须满足 0 &lt; n &lt; f，当前配置不会被渲染。</p>}
      </Section>

      <Section title="网格与稳定面号">
        <select value={mesh?.id ?? ''} onChange={(e) => onSelectMesh(e.target.value)}>
          {scene.meshes.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}（{m.indices.length / 3} 面）
            </option>
          ))}
        </select>
        {mesh && (
          <>
            <div className="row-actions">
              <label className="check">
                <input type="checkbox" checked={mesh.visible}
                  onChange={(e) => updateMesh({ ...mesh, visible: e.target.checked })} />
                可见
              </label>
              <button
                onClick={() => {
                  // 新增一个小三角形，面号取最大号 +1，旧面号不变
                  const k = (mesh.faceIds?.length ?? 0) + 1;
                  const z = -2 - (k % 5);
                  const next = addTriangle(mesh, [
                    { pos: [-0.4, -0.4, z], color: rgb(0.9, 0.3, 0.3) },
                    { pos: [0.4, -0.4, z], color: rgb(0.3, 0.9, 0.3) },
                    { pos: [0, 0.4, z], color: rgb(0.3, 0.3, 0.9) },
                  ]);
                  updateMesh(next);
                }}
              >
                新增三角形（新稳定面号）
              </button>
            </div>
            <div className="face-list">
              <div className="face-list-head">
                <span>面号（稳定）</span><span>顶点索引</span><span>操作</span>
              </div>
              {mesh.faceIds?.map((fid, local) => (
                <div className="face-row" key={fid}>
                  <span>{fid}</span>
                  <span className="mono">
                    {mesh.indices[local * 3]}, {mesh.indices[local * 3 + 1]}, {mesh.indices[local * 3 + 2]}
                  </span>
                  <button onClick={() => updateMesh(removeTriangle(mesh, local))}>删除</button>
                </div>
              ))}
            </div>
          </>
        )}
      </Section>

      {mesh && (
        <Section title="模型矩阵（平移 / 欧拉角 / 缩放）">
          {(() => {
            const d = draftFor(mesh);
            return (
              <>
                <div className="grid3">
                  {(['t', 'rDeg', 's'] as const).map((key) =>
                    (['X', 'Y', 'Z'] as const).map((axis, i) => (
                      <NumberField
                        key={key + axis}
                        label={`${key === 't' ? '平移' : key === 'rDeg' ? '旋转°' : '缩放'} ${axis}`}
                        value={d[key][i]}
                        step={key === 'rDeg' ? 5 : 0.1}
                        onChange={(v) => {
                          const v3: [number, number, number] = [...d[key]] as [number, number, number];
                          v3[i] = v;
                          applyTransform({ [key]: v3 } as Partial<TransformDraft>);
                        }}
                      />
                    )),
                  )}
                </div>
                <MatrixView matrix={mesh.modelMatrix} />
              </>
            );
          })()}
        </Section>
      )}

      {mesh && (
        <Section title={`顶点线性 RGB 颜色（[0,1]，共 ${mesh.vertices.length} 个）`}>
          <div className="vertex-list">
            {mesh.vertices.slice(0, 40).map((vtx, vi) => (
              <div className="vertex-row" key={vi}>
                <span className="mono">v{vi} ({vtx.pos.map((p) => p.toFixed(2)).join(', ')})</span>
                {(['r', 'g', 'b'] as const).map((ch) => (
                  <input
                    key={ch}
                    type="number" min={0} max={1} step={0.05} value={vtx.color[ch]}
                    onChange={(e) => {
                      const val = Math.min(1, Math.max(0, parseFloat(e.target.value) || 0));
                      const vertices = mesh.vertices.map((v, j) =>
                        j === vi ? { ...v, color: { ...v.color, [ch]: val } } : v);
                      updateMesh({ ...mesh, vertices });
                    }}
                  />
                ))}
              </div>
            ))}
            {mesh.vertices.length > 40 && <p className="muted">顶点较多，仅显示前 40 个；基准场景颜色在生成时确定。</p>}
          </div>
        </Section>
      )}
    </div>
  );
}

function MatrixView({ matrix }: { matrix: number[] }): React.ReactElement {
  return (
    <div className="matrix-view mono" title="列主序 4×4 模型矩阵">
      {Array.from({ length: 4 }, (_, row) => (
        <div key={row}>
          {Array.from({ length: 4 }, (_, col) => matrix[col * 4 + row].toFixed(3)).join('  ')}
        </div>
      ))}
    </div>
  );
}
