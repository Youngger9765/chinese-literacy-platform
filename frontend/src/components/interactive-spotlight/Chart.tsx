/**
 * 統計圖：長條圖、圓形圖。學生在圖上拖曳畫出來，也可以用滑桿或 ＋－ 微調（鍵盤也能操作）。
 * 畫的時候不標數字，要自己對刻度；答對後才標出數值。
 */
import React, { useId, useRef, useState } from 'react';
import { editableBars } from './engine';
import { Rich, Ui, useSlicer } from './text';
import type { ChartSpec } from './types';

interface Props {
  spec: ChartSpec;
  /** 學生畫的值，順序同 `editableBars`；圓形圖只有一個 */
  values?: number[];
  onChange?: (values: number[]) => void;
  locked?: boolean;
  /** 示範用：畫到第幾步（1 座標軸、2 刻度與類別、3 圖形、4 標題） */
  stage?: number;
}

const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));

const Label: React.FC<{ raw: string; start?: number; end?: number }> = ({ raw, start = 0, end }) => (
  <>{useSlicer()(raw)(start, end ?? raw.length)}</>
);

const Fine: React.FC<{ label: React.ReactNode; value: number; max: number; locked: boolean; onChange: (v: number) => void }> = ({
  label,
  value,
  max,
  locked,
  onChange,
}) => {
  const id = useId();
  const nudge = (d: number) => (
    <button type="button" className="ks-mv" aria-label={d > 0 ? '多一點' : '少一點'} disabled={locked} onClick={() => onChange(clamp(value + d, max))}>
      {d > 0 ? '＋' : '－'}
    </button>
  );
  return (
    <div className="ks-chart-row">
      <label htmlFor={id}>{label}</label>
      <div className="ks-chart-fine">
        {nudge(-1)}
        <input id={id} type="range" min={0} max={max} step={1} value={value} disabled={locked} onChange={(e) => onChange(Number(e.target.value))} />
        {nudge(1)}
      </div>
    </div>
  );
};

/** 按住拖曳：放開之前手指離開圖也繼續算 */
function useDrag(onPoint: (e: React.PointerEvent<SVGElement>) => void, locked: boolean) {
  const dragging = useRef(false);
  const stop = () => {
    dragging.current = false;
  };
  return {
    onPointerDown: (e: React.PointerEvent<SVGElement>) => {
      if (locked) return;
      dragging.current = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      e.preventDefault();
      onPoint(e);
    },
    onPointerMove: (e: React.PointerEvent<SVGElement>) => {
      if (dragging.current && !locked) onPoint(e);
    },
    onPointerUp: stop,
    onPointerCancel: stop,
  };
}

const BAR = { W: 560, H: 360, L: 58, R: 16, T: 26, B: 78 };

const BarColumn: React.FC<{ x: number; width: number; max: number; empty: boolean; locked: boolean; onChange: (v: number) => void }> = ({
  x,
  width,
  max,
  empty,
  locked,
  onChange,
}) => {
  const { T, B, H } = BAR;
  const ph = H - T - B;
  const drag = useDrag((e) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.height) onChange(clamp(Math.round((1 - (e.clientY - box.top) / box.height) * max), max));
  }, locked);
  return (
    <>
      <rect x={x} width={width} y={T} height={ph} className="ks-drop" {...drag} />
      {empty && !locked && (
        <text x={x + width / 2} y={T + ph / 2} className="ks-drop-tip" textAnchor="middle">
          在這裡畫
        </text>
      )}
    </>
  );
};

const BarChart: React.FC<Required<Pick<Props, 'spec' | 'values' | 'locked' | 'stage'>> & { onChange?: Props['onChange'] }> = ({
  spec,
  values,
  onChange,
  locked,
  stage,
}) => {
  const { W, H, L, R, T, B } = BAR;
  const bars = spec.bars ?? [];
  const max = spec.max ?? 100;
  const step = spec.step ?? 10;
  const ph = H - T - B;
  const slot = (W - L - R) / bars.length;
  const width = Math.min(46, slot * 0.56);
  const y = (v: number) => T + ph - (v / max) * ph;
  const edits = editableBars(spec);
  const set = (k: number, v: number) => onChange?.(values.map((old, i) => (i === k ? v : old)));
  const lines = Array.from({ length: Math.floor(max / (step / 2)) + 1 }, (_, i) => (i * step) / 2);
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="ks-chart-svg" role="img" aria-label={spec.title ?? '長條圖'}>
        <line x1={L} x2={L} y1={T - 8} y2={T + ph} className="ks-axis" />
        <line x1={L} x2={W - R} y1={T + ph} y2={T + ph} className="ks-axis" />
        <text x={L - 6} y={T - 12} className="ks-tick" textAnchor="end">
          <Label raw={spec.yLabel ?? '(%)'} />
        </text>
        {spec.xLabel && (
          <text x={W - R} y={T + ph + 58} className="ks-tick" textAnchor="end">
            <Label raw={spec.xLabel} />
          </text>
        )}
        {stage >= 2 &&
          lines.map((v) => (
            <g key={v}>
              {v > 0 && <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={v % step ? 'ks-grid ks-minor' : 'ks-grid'} />}
              {v % step === 0 && (
                <text x={L - 8} y={y(v) + 5} className="ks-tick" textAnchor="end">
                  {v}
                </text>
              )}
            </g>
          ))}
        {bars.map((b, i) => {
          const cx = L + slot * i + slot / 2;
          const k = edits.indexOf(i);
          const v = k >= 0 ? values[k] : b.value;
          const h = Math.max(v > 0 ? 1.5 : 0, (v / max) * ph);
          const half = b.label.length > 4 ? Math.ceil(b.label.length / 2) : b.label.length;
          const shown = k >= 0 ? locked : b.showValue !== false;
          return (
            <g key={i}>
              {stage >= 2 && (
                <text x={cx} y={T + ph + 22} className="ks-cat" textAnchor="middle">
                  <Label raw={b.label} end={half} />
                </text>
              )}
              {stage >= 2 && half < b.label.length && (
                <text x={cx} y={T + ph + 41} className="ks-cat" textAnchor="middle">
                  <Label raw={b.label} start={half} />
                </text>
              )}
              {stage >= 3 && (
                <>
                  <rect x={cx - width / 2} width={width} y={T + ph - h} height={h} className={k >= 0 ? 'ks-bar ks-edit' : 'ks-bar'} />
                  {k >= 0 && (
                    <BarColumn x={cx - slot / 2 + 3} width={slot - 6} max={max} empty={!v} locked={locked} onChange={(nv) => set(k, nv)} />
                  )}
                  {shown && (
                    <text x={cx} y={T + ph - h - 6} className="ks-val" textAnchor="middle">
                      {b.text ?? `${v}${spec.unit ?? '%'}`}
                    </text>
                  )}
                </>
              )}
            </g>
          );
        })}
        {stage >= 4 && spec.title && (
          <text x={(L + W - R) / 2} y={H - 6} className="ks-ctitle" textAnchor="middle">
            <Label raw={spec.title} />
          </text>
        )}
      </svg>
      {onChange && (
        <div className="ks-chart-ctrl">
          {edits.map((i, k) => (
            <Fine
              key={i}
              label={<Ui k="barFine" values={{ name: bars[i].label }} />}
              value={values[k]}
              max={max}
              locked={locked}
              onChange={(v) => set(k, v)}
            />
          ))}
        </div>
      )}
    </>
  );
};

const PIE = { W: 360, H: 330, cx: 180, cy: 150, r: 118 };

const at = (pct: number, r: number): [number, number] => {
  const a = (pct / 100) * 2 * Math.PI - Math.PI / 2;
  return [PIE.cx + r * Math.cos(a), PIE.cy + r * Math.sin(a)];
};

function slicePath(v: number): string {
  const { cx, cy, r } = PIE;
  if (v <= 0) return '';
  if (v >= 100) return `M${cx},${cy - r} A${r},${r} 0 1 1 ${cx - 0.01},${cy - r} Z`;
  const [x, y] = at(v, r);
  return `M${cx},${cy} L${cx},${cy - r} A${r},${r} 0 ${v > 50 ? 1 : 0} 1 ${x},${y} Z`;
}

const PieChart: React.FC<Required<Pick<Props, 'spec' | 'values' | 'locked' | 'stage'>> & { onChange?: Props['onChange'] }> = ({
  spec,
  values,
  onChange,
  locked,
  stage,
}) => {
  const { W, H, cx, cy, r } = PIE;
  const v = values[0];
  const slices = spec.slices ?? 10;
  const drag = useDrag((e) => {
    const box = e.currentTarget.getBoundingClientRect();
    let a = Math.atan2(e.clientY - (box.top + box.height / 2), e.clientX - (box.left + box.width / 2)) + Math.PI / 2;
    if (a < 0) a += 2 * Math.PI;
    const next = Math.round((a / (2 * Math.PI)) * 100);
    // 拖過 12 點鐘方向時不要從 99 跳回 0，也不要從 0 跳到 99
    onChange?.([v > 85 && next < 15 ? 100 : v < 15 && next > 85 ? 0 : next]);
  }, locked);
  const [lx, ly] = at(v / 2, r * 0.6);
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="ks-chart-svg ks-pie" role="img" aria-label={spec.title ?? '圓形圖'}>
        <circle cx={cx} cy={cy} r={r} className="ks-pie-ring" />
        {stage >= 3 && <path d={slicePath(v)} className="ks-bar ks-edit" />}
        {stage >= 2 &&
          Array.from({ length: slices }, (_, k) => {
            const pct = (k / slices) * 100;
            const [x, y] = at(pct, r);
            const [tx, ty] = at(pct, r + 16);
            return (
              <g key={k}>
                <line x1={cx} y1={cy} x2={x} y2={y} className="ks-grid" />
                {spec.tickLabels !== false && (
                  <text x={tx} y={ty + 5} className="ks-tick" textAnchor="middle">
                    {pct}
                  </text>
                )}
              </g>
            );
          })}
        {stage >= 3 && (!onChange || locked) && v > 0 && (
          <text x={lx} y={ly + 5} className="ks-val" textAnchor="middle">
            {spec.label && <Label raw={spec.label} />} {v}%
          </text>
        )}
        {stage >= 4 && spec.title && (
          <text x={cx} y={H - 8} className="ks-ctitle" textAnchor="middle">
            <Label raw={spec.title} />
          </text>
        )}
        {onChange && <circle cx={cx} cy={cy} r={r + 14} className="ks-drop ks-pie-hit" {...drag} />}
      </svg>
      {onChange && (
        <div className="ks-chart-ctrl">
          <Fine label={<Ui k="pieFine" />} value={v} max={100} locked={locked} onChange={(n) => onChange([n])} />
        </div>
      )}
    </>
  );
};

export const Chart: React.FC<Props> = ({ spec, values, onChange, locked = false, stage = 4 }) => {
  const Inner = spec.kind === 'pie' ? PieChart : BarChart;
  return (
    <div className={`ks-chart ks-chart-${spec.kind}${locked ? ' ks-locked-chart' : ''}`}>
      <Inner spec={spec} values={values ?? (spec.kind === 'pie' ? [spec.value ?? 0] : [])} onChange={onChange} locked={locked} stage={stage} />
    </div>
  );
};

/** 示範圖：一步一步看圖怎麼畫出來 */
export const ChartDemo: React.FC<{ spec: ChartSpec }> = ({ spec }) => {
  const steps = spec.demo ?? [];
  const [cur, setCur] = useState(1);
  return (
    <div className="ks-demo">
      <Chart spec={spec} stage={steps.length ? cur : 4} />
      {steps.length > 0 && (
        <>
          <p className="ks-demo-cap">
            <strong>
              <Ui k="demoStep" values={{ n: cur, total: steps.length }} />
            </strong>
            {'　'}
            <Rich raw={steps[cur - 1]} />
          </p>
          <div className="ks-actions">
            <button type="button" className="ks-btn" disabled={cur === 1} onClick={() => setCur(cur - 1)}>
              ← <Ui k="demoPrev" />
            </button>
            <button type="button" className="ks-btn ks-check" disabled={cur === steps.length} onClick={() => setCur(cur + 1)}>
              <Ui k="demoNext" /> →
            </button>
          </div>
        </>
      )}
    </div>
  );
};
