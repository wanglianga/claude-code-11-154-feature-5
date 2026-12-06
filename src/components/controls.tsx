import React from 'react';

export function NumberField(props: {
  label: string;
  value: number;
  step?: number;
  min?: number;
  max?: number;
  onChange: (v: number) => void;
  invalid?: boolean;
}): React.ReactElement {
  const { label, value, step = 0.1, min, max, onChange, invalid } = props;
  return (
    <label className={`num-field${invalid ? ' invalid' : ''}`}>
      <span>{label}</span>
      <input
        type="number"
        value={Number.isFinite(value) ? round(value) : value}
        step={step}
        min={min}
        max={max}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </label>
  );
}

function round(v: number): number {
  return Math.abs(v) >= 100 ? v : Math.round(v * 10000) / 10000;
}

export function Section(props: { title: string; children: React.ReactNode; extra?: React.ReactNode }): React.ReactElement {
  return (
    <section className="panel-section">
      <header>
        <h3>{props.title}</h3>
        {props.extra}
      </header>
      <div className="section-body">{props.children}</div>
    </section>
  );
}

export function StatRow(props: { label: string; value: React.ReactNode; hint?: string }): React.ReactElement {
  return (
    <div className="stat-row" title={props.hint ?? ''}>
      <span className="stat-label">{props.label}</span>
      <span className="stat-value">{props.value}</span>
    </div>
  );
}
