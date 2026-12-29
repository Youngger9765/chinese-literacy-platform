/** 九種題型，加上題組。規則都在 engine.ts，這裡只負責畫出來、收學生的動作。 */
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Chart, ChartDemo } from './Chart';
import { Disclosure, Figures, ReadingBox } from './blocks';
import {
  answerOf,
  cellOf,
  check,
  hintsOf,
  isGraded,
  isMulti,
  judge,
  openFollowup,
  parseSlots,
  submitFollowup,
  tableParts,
  visibleParts,
  type SlotPart,
  type UiKey,
} from './engine';
import { NoteText, Rich, Ui } from './text';
import type {
  Answer,
  ChartItem,
  ChoiceItem,
  GroupItem,
  Hint,
  InlineItem,
  ItemState,
  ItemStates,
  LeafItem,
  MarkItem,
  OpenItem,
  OrderItem,
  SlotAnswer,
  SortItem,
  SpotlightItem,
  TableItem,
  TextItem,
} from './types';

interface Store {
  states: ItemStates;
  set: (key: string, next: ItemState) => void;
}
const StoreContext = createContext<Store>({ states: {}, set: () => {} });
export const StoreProvider = StoreContext.Provider;

interface QuestionProps<T extends LeafItem> {
  item: T;
  answer: Answer;
  /** 上一次檢查時，哪幾格不對（改過的那幾格不算） */
  bad: boolean[];
  /** 答對了 */
  done: boolean;
  /** 不能再改 */
  locked: boolean;
  onAnswer: (a: Answer) => void;
}

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');
const toggle = (list: number[], i: number) => (list.includes(i) ? list.filter((x) => x !== i) : [...list, i]);

const Choice: React.FC<QuestionProps<ChoiceItem>> = ({ item, answer, bad, locked, onAnswer }) => {
  const chosen = answer as number[];
  const multi = isMulti(item);
  const layout = item.layout ?? (item.options.join('').length < 40 ? 'row' : 'col');
  return (
    <>
      {multi && (
        <p className="ks-note">
          <Ui k="multi" />
        </p>
      )}
      <div className={`ks-options ks-${layout}`} role="group" aria-label="選項">
        {item.options.map((option, i) => (
          <button
            key={i}
            type="button"
            className={cx('ks-opt', chosen.includes(i) && 'ks-on', !multi && bad[0] && chosen[0] === i && 'ks-nope')}
            aria-pressed={chosen.includes(i)}
            disabled={locked}
            onClick={() => onAnswer(multi ? toggle(chosen, i) : [i])}
          >
            <span className="ks-box" aria-hidden="true" />
            <span className="ks-opt-t">
              <Rich raw={option} />
            </span>
          </button>
        ))}
      </div>
    </>
  );
};

const MARK_NOTE = { circle: 'markCircle', underline: 'markUnderline', strike: 'markStrike' } as const;

const Mark: React.FC<QuestionProps<MarkItem>> = ({ item, answer, locked, onAnswer }) => {
  const picked = answer as number[];
  const style = item.style ?? 'circle';
  let pos = 0;
  return (
    <>
      <p className="ks-note">
        <Ui k={MARK_NOTE[style]} />
      </p>
      <p className={cx('ks-mark-line', `ks-${style}`, (item.unit === 'clause' || item.unit === 'sentence') && 'ks-long')}>
        {item.tokens.map(([length, kind], i) => {
          const start = pos;
          pos += length;
          const text = <Rich raw={item.text} start={start} end={pos} />;
          if (!kind) return <React.Fragment key={i}>{text}</React.Fragment>;
          return (
            <button
              key={i}
              type="button"
              className={cx('ks-tok', picked.includes(i) && 'ks-on')}
              aria-pressed={picked.includes(i)}
              disabled={locked}
              onClick={() => onAnswer(toggle(picked, i))}
            >
              {text}
            </button>
          );
        })}
      </p>
    </>
  );
};

interface SlotsProps {
  raw: string;
  parts: SlotPart[];
  values: SlotAnswer[];
  bad: boolean[];
  done: boolean;
  locked: boolean;
  onSlot: (slot: number, v: SlotAnswer) => void;
}

const Slots: React.FC<SlotsProps> = ({ raw, parts, values, bad, done, locked, onSlot }) => (
  <>
    {parts.map((p, i) => {
      if (p.kind === 'text') return <Rich key={i} raw={raw} start={p.start} end={p.end} />;
      const value = values[p.slot];
      const state = done ? 'ks-good' : bad[p.slot] && 'ks-bad';
      if (p.kind === 'pick') {
        const chosen = Array.isArray(value) ? value : [];
        return (
          <span key={i} className={cx('ks-pick', state)} role="group" aria-label="選一個">
            （
            {p.options.map((o, k) => (
              <button
                key={k}
                type="button"
                className={cx('ks-pick-o', chosen.includes(k) && 'ks-on')}
                aria-pressed={chosen.includes(k)}
                disabled={locked}
                onClick={() => onSlot(p.slot, p.answer.length > 1 ? toggle(chosen, k) : [k])}
              >
                <Rich raw={raw} start={o.start} end={o.end} />
              </button>
            ))}
            ）
          </span>
        );
      }
      const field = {
        className: cx('ks-fill', p.kind === 'fill-long' && 'ks-long', state),
        'aria-label': '填寫答案',
        'aria-invalid': !done && bad[p.slot] ? true : undefined,
        autoComplete: 'off',
        readOnly: locked,
        value: typeof value === 'string' ? value : '',
        onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onSlot(p.slot, e.target.value),
      };
      return p.kind === 'fill-long' ? (
        <textarea key={i} rows={2} {...field} />
      ) : (
        <input key={i} type="text" style={{ width: `${Math.min(Math.max(p.width + 2, 4), 18)}em` }} {...field} />
      );
    })}
  </>
);

const useSlotSetter = (answer: Answer, onAnswer: (a: Answer) => void) => (slot: number, v: SlotAnswer) =>
  onAnswer((answer as SlotAnswer[]).map((old, i) => (i === slot ? v : old)));

const Inline: React.FC<QuestionProps<InlineItem>> = ({ item, answer, onAnswer, ...rest }) => {
  const parts = useMemo(() => parseSlots(item.text), [item.text]);
  const onSlot = useSlotSetter(answer, onAnswer);
  return (
    <div className="ks-inline">
      <Slots raw={item.text} parts={parts} values={answer as SlotAnswer[]} onSlot={onSlot} {...rest} />
    </div>
  );
};

const Table: React.FC<QuestionProps<TableItem>> = ({ item, answer, onAnswer, ...rest }) => {
  const parts = useMemo(() => tableParts(item), [item]);
  const onSlot = useSlotSetter(answer, onAnswer);
  return (
    <>
      <p className="ks-note ks-table-tip">
        <Ui k="tableScroll" />
      </p>
      <div className="ks-table-wrap">
        <table className="ks-table">
          {item.caption && (
            <caption>
              <Rich raw={item.caption} />
            </caption>
          )}
          {item.headers && (
            <thead>
              <tr>
                {item.headers.map((c, i) => (
                  <th key={i} scope="col">
                    <Rich raw={c} />
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {item.rows.map((row, r) => (
              <tr key={r}>
                {row.map((raw, c) => {
                  const cell = cellOf(raw);
                  const head = cell.head || (item.rowHeader && c === 0);
                  const Tag = head ? 'th' : 'td';
                  return (
                    <Tag key={c} scope={head ? 'row' : undefined} colSpan={cell.span} rowSpan={cell.rows}>
                      <Slots raw={cell.t} parts={parts[r][c]} values={answer as SlotAnswer[]} onSlot={onSlot} {...rest} />
                    </Tag>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
};

const Writing: React.FC<QuestionProps<TextItem | OpenItem>> = ({ item, answer, locked, onAnswer }) => (
  <>
    {item.frame && (
      <p className="ks-frame">
        <Ui k="frame" />
        <Rich raw={item.frame} />
      </p>
    )}
    <textarea
      className="ks-answer"
      rows={item.rows ?? 3}
      placeholder={item.placeholder ?? (item.type === 'open' ? '寫下你的想法，沒有標準答案' : '用自己的話寫下來')}
      aria-label="作答區"
      readOnly={locked}
      value={answer as string}
      onChange={(e) => onAnswer(e.target.value)}
    />
  </>
);

const Order: React.FC<QuestionProps<OrderItem>> = ({ item, answer, locked, onAnswer }) => {
  const order = answer as number[];
  const listRef = useRef<HTMLOListElement>(null);
  const moved = useRef<{ id: number; dir: 'up' | 'down' } | null>(null);
  // 移動之後焦點跟著那一張走，用鍵盤的人可以連續按
  useEffect(() => {
    if (!moved.current) return;
    const { id, dir } = moved.current;
    moved.current = null;
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>(`[data-id="${id}"] button`) ?? [])];
    (buttons.find((b) => b.dataset.dir === dir && !b.disabled) ?? buttons.find((b) => !b.disabled))?.focus();
  }, [order]);
  const move = (at: number, d: -1 | 1) => {
    const next = [...order];
    [next[at], next[at + d]] = [next[at + d], next[at]];
    moved.current = { id: order[at], dir: d < 0 ? 'up' : 'down' };
    onAnswer(next);
  };
  return (
    <>
      <p className="ks-note">
        <Ui k="orderNote" />
      </p>
      <ol className="ks-order" ref={listRef}>
        {order.map((id, at) => (
          <li key={id} data-id={id} className="ks-order-i">
            <span className="ks-order-t">
              <Rich raw={item.items[id]} />
            </span>
            <span className="ks-order-b">
              <button type="button" className="ks-mv" data-dir="up" aria-label="往上移" disabled={locked || at === 0} onClick={() => move(at, -1)}>
                ▲
              </button>
              <button
                type="button"
                className="ks-mv"
                data-dir="down"
                aria-label="往下移"
                disabled={locked || at === order.length - 1}
                onClick={() => move(at, 1)}
              >
                ▼
              </button>
            </span>
          </li>
        ))}
      </ol>
    </>
  );
};

const Sort: React.FC<QuestionProps<SortItem>> = ({ item, answer, bad, done, locked, onAnswer }) => {
  const picks = answer as number[];
  return (
    <div className="ks-sort">
      {item.items.map((card, i) => (
        <div key={i} className={cx('ks-sort-r', done ? 'ks-good' : bad[i] && 'ks-bad')} role="group" aria-label={`第 ${i + 1} 張`}>
          <div className="ks-sort-t">
            <Rich raw={card.t} />
          </div>
          <div className="ks-sort-b">
            {item.categories.map((category, c) => (
              <button
                key={c}
                type="button"
                className={cx('ks-sort-c', picks[i] === c && 'ks-on')}
                aria-pressed={picks[i] === c}
                disabled={locked}
                onClick={() => onAnswer(picks.map((old, k) => (k === i ? c : old)))}
              >
                <Rich raw={category} />
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
};

const Drawing: React.FC<QuestionProps<ChartItem>> = ({ item, answer, locked, onAnswer }) => (
  <>
    <p className="ks-note">
      <Ui k={item.chart.kind === 'pie' ? 'pieNote' : 'barNote'} />
    </p>
    <Chart spec={item.chart} values={answer as number[]} onChange={onAnswer} locked={locked} />
  </>
);

const QUESTIONS = {
  choice: Choice,
  mark: Mark,
  inline: Inline,
  table: Table,
  text: Writing,
  open: Writing,
  order: Order,
  sort: Sort,
  chart: Drawing,
} as const;

// ── 回饋、提示、追問 ────────────────────────────────────────────────────────

const HintRow: React.FC<{ hint: Hint; index: number; picked: number[]; onPick: (picked: number[]) => void }> = ({
  hint,
  index,
  picked,
  onPick,
}) => {
  const choice = typeof hint === 'string' ? null : hint.choice;
  const solved = !!choice && picked.includes(choice.answer);
  const last = picked[picked.length - 1];
  return (
    <li className="ks-hint">
      <span className="ks-hint-n">
        <Ui k="hint" values={{ n: index + 1 }} />
      </span>
      <div className="ks-hint-body">
        <Rich raw={choice ? choice.prompt : (hint as string)} />
      </div>
      {choice && (
        <>
          <div className="ks-mini">
            {choice.options.map((option, i) => (
              <button
                key={i}
                type="button"
                className={cx('ks-mini-o', picked.includes(i) && (i === choice.answer ? 'ks-good' : 'ks-nope'))}
                disabled={solved || picked.includes(i)}
                onClick={() => onPick([...picked, i])}
              >
                <Rich raw={option} />
              </button>
            ))}
          </div>
          <div className="ks-mini-fb">
            {picked.length > 0 &&
              (solved ? (
                choice.then ? <Rich raw={choice.then} /> : <Ui k="miniRight" />
              ) : choice.why?.[last] ? (
                <Rich raw={choice.why[last]} />
              ) : (
                <Ui k="miniWrong" />
              ))}
          </div>
        </>
      )}
    </li>
  );
};

const Message: React.FC<{ item: LeafItem; state: ItemState; need: UiKey | null }> = ({ item, state, need }) => {
  if (need) {
    return (
      <div className="ks-msg ks-info">
        <Ui k={need} />
      </div>
    );
  }
  if (state.st && !isGraded(item)) {
    const closing = 'closing' in item ? item.closing : undefined;
    return (
      <div className="ks-msg ks-ok">
        <span className="ks-badge ks-solo">
          ✍️ <Ui k="openDone" />
        </span>{' '}
        {closing ? <Rich raw={closing} /> : <Ui k="openClosing" />}
      </div>
    );
  }
  if (state.st) {
    return (
      <div className="ks-msg ks-ok">
        <span className={`ks-badge ks-${state.st}`}>
          {state.st === 'solo' ? '⭐ ' : '💡 '}
          <Ui k={state.st} />
        </span>{' '}
        <Ui k={state.st === 'solo' ? 'okSolo' : 'okHinted'} />
        {item.explain && (
          <div className="ks-explain">
            <Rich raw={item.explain} />
          </div>
        )}
      </div>
    );
  }
  if (state.chk === undefined || !isGraded(item)) return null;
  const { notes } = judge(item, state.chk);
  return (
    <div className="ks-msg ks-no">
      {state.ask ? (
        <>
          <strong>
            🙋 <Ui k="flagTitle" />
          </strong>
          <Ui k="flagged" />
        </>
      ) : (
        <Ui k={state.lv === 1 ? 'wrongFirst' : 'wrongMore'} values={{ n: state.lv ?? 1 }} />
      )}
      {notes.length > 0 && (
        <div className="ks-specific">
          {notes.map((note, i) => (
            <div key={i}>
              <NoteText note={note} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/** 追問：回答完一個才出現下一個 */
const FollowUps: React.FC<{
  questions: string[];
  state: ItemState;
  current: number | null;
  onDraft: (v: string) => void;
  onSubmit: () => void;
}> = ({ questions, state, current, onDraft, onSubmit }) => {
  const answered = state.fu ?? [];
  const shown = current === null ? answered.length : current + 1;
  return (
    <div className="ks-follow">
      {questions.slice(0, shown).map((q, i) => (
        <div key={i} className="ks-fu">
          <p className="ks-fu-q">
            🔎 <Rich raw={q} />
          </p>
          <textarea
            className="ks-answer"
            rows={2}
            placeholder="寫下你的想法"
            aria-label={`追問 ${i + 1} 作答`}
            readOnly={i < answered.length}
            value={i < answered.length ? answered[i] : state.fd ?? ''}
            onChange={(e) => onDraft(e.target.value)}
          />
          {i === current && (
            <div className="ks-actions">
              <button type="button" className="ks-btn ks-check" onClick={onSubmit}>
                <Ui k="written" />
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
};

const EMPTY: ItemState = {};

const Leaf: React.FC<{ item: LeafItem }> = ({ item }) => {
  const { states, set } = useContext(StoreContext);
  const state = states[item.key] ?? EMPTY;
  const [need, setNeed] = useState<UiKey | null>(null);
  const answer = answerOf(item, state);
  const graded = isGraded(item);
  const done = !!state.st;
  const locked = done || (!graded && state.chk !== undefined);
  const followups = 'followups' in item ? item.followups ?? [] : [];
  const current = openFollowup(item, state);

  const bad = useMemo(() => {
    if (!graded || done || state.chk === undefined) return [];
    const now = answerOf(item, state);
    const same = (i: number) => JSON.stringify((now as SlotAnswer[])[i]) === JSON.stringify((state.chk as SlotAnswer[])[i]);
    const verdict = judge(item, state.chk);
    if (item.type === 'choice') return [!verdict.ok && same(0)];
    return (verdict.bad ?? []).map((b, i) => b && same(i));
  }, [item, state, graded, done]);

  const run = (result: { state: ItemState; need?: UiKey }) => {
    setNeed(result.need ?? null);
    if (result.state !== state) set(item.key, result.state);
  };
  const Question = QUESTIONS[item.type] as React.FC<QuestionProps<LeafItem>>;

  return (
    <>
      <Question
        item={item}
        answer={answer}
        bad={bad}
        done={done && graded}
        locked={locked}
        onAnswer={(a) => {
          setNeed(null);
          set(item.key, { ...state, a });
        }}
      />
      <div className="ks-actions">
        <button type="button" className="ks-btn ks-check" disabled={locked} onClick={() => run(check(item, state))}>
          <Ui k={item.type === 'open' ? 'written' : 'check'} />
        </button>
      </div>
      {!graded && state.chk !== undefined && (
        <FollowUps
          questions={followups}
          state={state}
          current={current}
          onDraft={(fd) => {
            setNeed(null);
            set(item.key, { ...state, fd });
          }}
          onSubmit={() => run(submitFollowup(item, state))}
        />
      )}
      <div className="ks-coach" aria-live="polite">
        <Message item={item} state={state} need={need} />
        {!!state.lv && (
          <ol className="ks-hints">
            {hintsOf(item)
              .slice(0, state.lv)
              .map((hint, i) => (
                <HintRow
                  key={i}
                  hint={hint}
                  index={i}
                  picked={state.mini?.[i] ?? []}
                  onPick={(picked) => set(item.key, { ...state, mini: { ...state.mini, [i]: picked } })}
                />
              ))}
          </ol>
        )}
      </div>
      {!graded && done && 'perspectives' in item && item.perspectives && (
        <Disclosure className="ks-persp" title={<Ui k="perspectives" />}>
          <ul>
            {item.perspectives.map((p, i) => (
              <li key={i}>
                <Rich raw={p} />
              </li>
            ))}
          </ul>
        </Disclosure>
      )}
    </>
  );
};

const Group: React.FC<{ item: GroupItem }> = ({ item }) => {
  const { states } = useContext(StoreContext);
  const shown = visibleParts(item.parts, item.sequential, states);
  return (
    <>
      {item.parts.slice(0, shown).map((part, i) => (
        <Item key={i} item={part} number={`(${i + 1})`} />
      ))}
      {shown < item.parts.length && (
        <p className="ks-locked">
          🔒 <Ui k="lockedStep" />
        </p>
      )}
    </>
  );
};

export function Item({ item, number }: { item: SpotlightItem; number: string }) {
  const { states } = useContext(StoreContext);
  const state = item.type === 'group' ? undefined : states[item.key];
  return (
    <div
      className={item.type === 'group' ? 'ks-group' : cx('ks-item', state?.st && 'ks-done', state?.ask && 'ks-flagged')}
      data-item={item.type === 'group' ? undefined : item.key}
    >
      <div className="ks-item-h">
        <span className="ks-item-n">{item.label ? <Rich raw={item.label} /> : number}</span>
        {item.prompt && (
          <div className="ks-item-p">
            <Rich raw={item.prompt} />
          </div>
        )}
      </div>
      <ReadingBox reading={item.reading} />
      <Figures image={item.image} />
      {item.figure && <ChartDemo spec={item.figure} />}
      <div className="ks-item-b">{item.type === 'group' ? <Group item={item} /> : <Leaf item={item} />}</div>
    </div>
  );
}
