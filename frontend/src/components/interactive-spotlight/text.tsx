/**
 * 文字：標記（粗體、底線、螢光、換行）＋注音。
 *
 * 注音表用**原字串**（含標記、含 `{甲|*乙}`）查，槽位一格對一個 UTF-16 單位，所以這裡一律
 * 拿原字串的位置去切，⛔ 不要先把標記拿掉再查 —— 那會查不到，整句退回字型預設讀音。
 */
import React, { createContext, useContext, useMemo } from 'react';
import { useZhuyin } from '../../context/ZhuyinContext';
import { toRawUnits } from '../reading-steps/annotationOffsets';
import {
  difficultFlagsByRawIndex,
  renderDifficultFlaggedUnits,
  stripDifficultMarkers,
} from '../zhuyin/difficultSpanRenderer';
import type { Note, UiKey } from './engine';
import uiText from './uiText.json';

/** 原字串的第 a 到 b 個字 → 畫面上的字（注音開著就帶注音） */
type Slice = (a: number, b: number) => React.ReactNode;

const plainSlicer = (raw: string): Slice => (a, b) => raw.slice(a, b);
const TextContext = createContext<(raw: string) => Slice>(plainSlicer);

export const SpotlightTextProvider: React.FC<{ vocabulary: string[]; children: React.ReactNode }> = ({
  vocabulary,
  children,
}) => {
  const { processLinesSelective } = useZhuyin();
  const slicer = useMemo(() => {
    const cache = new Map<string, Slice>();
    return (raw: string): Slice => {
      let slice = cache.get(raw);
      if (!slice) {
        const line = processLinesSelective([raw], vocabulary)?.[0];
        const units = line == null ? null : toRawUnits(stripDifficultMarkers(line));
        if (units && units.length === raw.length) {
          const flags = difficultFlagsByRawIndex(line!);
          slice = (a, b) => renderDifficultFlaggedUnits(units.slice(a, b), flags.slice(a, b), a);
        } else slice = plainSlicer(raw);
        cache.set(raw, slice);
      }
      return slice;
    };
  }, [processLinesSelective, vocabulary]);
  return <TextContext.Provider value={slicer}>{children}</TextContext.Provider>;
};

export const useSlicer = () => useContext(TextContext);

const MARKS = [
  ['**', 'strong'],
  ['__', 'u'],
  ['==', 'mark'],
] as const;

/** 標記只有成對才算；沒有配到對的照原樣印出來 */
function renderMarks(raw: string, start: number, end: number, slice: Slice): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let from = start;
  const flush = (to: number) => {
    let a = from;
    for (let i = from; i < to; i++) {
      if (raw[i] !== '\n') continue;
      if (i > a) out.push(<React.Fragment key={a}>{slice(a, i)}</React.Fragment>);
      out.push(<br key={`br${i}`} />);
      a = i + 1;
    }
    if (to > a) out.push(<React.Fragment key={a}>{slice(a, to)}</React.Fragment>);
  };
  let i = start;
  while (i < end) {
    const found = MARKS.find(([m]) => raw.startsWith(m, i));
    const close = found ? raw.indexOf(found[0], i + 3) : -1;
    if (found && close !== -1 && close + 2 <= end) {
      flush(i);
      const Tag = found[1];
      out.push(<Tag key={`m${i}`}>{renderMarks(raw, i + 2, close, slice)}</Tag>);
      i = close + 2;
      from = i;
    } else i += 1;
  }
  flush(end);
  return out;
}

/** 課次資料裡的一段字 */
export const Rich: React.FC<{ raw: string | undefined; start?: number; end?: number }> = ({ raw, start = 0, end }) => {
  const slicer = useSlicer();
  if (!raw) return null;
  return <>{renderMarks(raw, start, end ?? raw.length, slicer(raw))}</>;
};

type Values = Record<string, string | number>;

/** 把 `{n}` 換成數字。包在切字那一層，所以 `**提示 {n}**` 這種跨過標記的也對。 */
const withValues = (raw: string, slice: Slice, values: Values): Slice => (a, b) => {
  const out: React.ReactNode[] = [];
  let last = a;
  for (const m of raw.slice(a, b).matchAll(/\{(\w+)\}/g)) {
    const at = a + m.index;
    out.push(<React.Fragment key={last}>{slice(last, at)}</React.Fragment>, <React.Fragment key={`v${at}`}>{values[m[1]]}</React.Fragment>);
    last = at + m[0].length;
  }
  return out.length ? [...out, <React.Fragment key={last}>{slice(last, b)}</React.Fragment>] : slice(a, b);
};

/** 介面上固定的話 */
export const Ui: React.FC<{ k: UiKey; values?: Values }> = ({ k, values }) => {
  const slicer = useSlicer();
  const raw = uiText[k];
  const slice = slicer(raw);
  return <>{renderMarks(raw, 0, raw.length, values ? withValues(raw, slice, values) : slice)}</>;
};

export const NoteText: React.FC<{ note: Note }> = ({ note }) =>
  'text' in note ? <Rich raw={note.text} /> : <Ui k={note.ui} values={note.values} />;
