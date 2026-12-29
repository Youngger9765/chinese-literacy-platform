/**
 * 互動聚光燈 —— 產品端重新設計的閱讀聚光燈（168 課）。
 *
 * 內容在 `backend/data/spotlight_interactive/<lesson_uid>.json`，跟著課文一起下來；
 * 規則在 engine.ts。答錯不給答案，依序給三層提示，提示用完就做 🙋 記號、放行到下一題。
 */
import React, { useMemo, useRef, useState } from 'react';
import { Disclosure, Figures, ImageBase, Paragraphs, PassageDrawer, ReadingBox } from './blocks';
import { ChartDemo } from './Chart';
import { allSettled, countStates, sectionOpen, type Counts } from './engine';
import { buildProgress, restore, type SpotlightProgress } from './progress';
import { Item, StoreProvider } from './questions';
import { Rich, SpotlightTextProvider, Ui } from './text';
import type { InteractiveSpotlight as Doc, ItemState, ItemStates, SpotlightSection } from './types';
import './interactiveSpotlight.css';

interface Props {
  spotlight: Doc;
  /** 本課語詞（「只標難字」的注音模式要用） */
  vocabulary?: string[];
  initialState?: Record<string, unknown>;
  onChange?: (progress: SpotlightProgress) => void;
  onComplete?: () => void;
}

const NO_WORDS: string[] = [];

const Summary: React.FC<{ counts: Counts; onOpenPassage?: () => void }> = ({ counts, onOpenPassage }) => {
  const done = counts.solo + counts.hinted;
  return (
    <div className="ks-summary">
      <div className="ks-sum-top">
        <span>
          <Ui k="progress" />
        </span>
        <span className="ks-count">
          {done} / {counts.total}
        </span>
      </div>
      <div className="ks-bar-track" role="progressbar" aria-label="完成的題數" aria-valuemin={0} aria-valuemax={counts.total} aria-valuenow={done}>
        <i style={{ width: `${counts.total ? (done / counts.total) * 100 : 0}%` }} />
      </div>
      <div className="ks-sum-k">
        <span>
          ⭐ <Ui k="solo" /> <b>{counts.solo}</b>
        </span>
        <span>
          💡 <Ui k="hinted" /> <b>{counts.hinted}</b>
        </span>
        <span>
          🙋 <Ui k="ask" /> <b>{counts.ask}</b>
        </span>
      </div>
      {onOpenPassage && (
        <button type="button" className="ks-btn ks-open-passage" onClick={onOpenPassage}>
          📖 <Ui k="openPassage" />
        </button>
      )}
    </div>
  );
};

const Section: React.FC<{ section: SpotlightSection; open: boolean }> = ({ section, open }) => (
  <section className="ks-sec">
    <h3 className="ks-sec-t">
      <Rich raw={section.title} />
    </h3>
    {!open ? (
      <p className="ks-locked">
        🔒 <Ui k="lockedSection" />
      </p>
    ) : (
      <div className="ks-sec-b">
        {section.guide && (
          <div className="ks-guide">
            <Rich raw={section.guide} />
          </div>
        )}
        {section.steps && (
          <ol className="ks-steps">
            {section.steps.map((s, i) => (
              <li key={i}>
                <Rich raw={s} />
              </li>
            ))}
          </ol>
        )}
        {section.example && (
          <Disclosure
            className="ks-example"
            open={section.exampleOpen}
            title={section.example.title ? <Rich raw={section.example.title} /> : <Ui k="example" />}
          >
            <Paragraphs text={section.example.text} />
            <Figures image={section.example.image} />
          </Disclosure>
        )}
        <ReadingBox reading={section.reading} />
        <Figures image={section.image} />
        {(section.charts ?? (section.chart ? [section.chart] : [])).map((spec, i) => (
          <ChartDemo key={i} spec={spec} />
        ))}
        {section.items.length > 0 && (
          <div className="ks-items">
            {section.items.map((item, i) => (
              <Item key={i} item={item} number={`${i + 1}.`} />
            ))}
          </div>
        )}
        {section.tip && (
          <p className="ks-tip">
            💡 <Rich raw={section.tip} />
          </p>
        )}
      </div>
    )}
  </section>
);

const InteractiveSpotlight: React.FC<Props> = ({ spotlight, vocabulary = NO_WORDS, initialState, onChange, onComplete }) => {
  const [progress, setProgress] = useState(() => restore(spotlight, initialState));
  // 同一個事件裡連續兩次更新時，第二次要接在第一次後面
  const latest = useRef(progress);
  const wasDone = useRef(allSettled(spotlight, progress.items));
  const [reading, setReading] = useState(false);

  const apply = (next: { items: ItemStates; selfCheck: number[] }) => {
    latest.current = next;
    setProgress(next);
    const saved = buildProgress(spotlight, next.items, next.selfCheck);
    onChange?.(saved);
    if (saved.allDone && !wasDone.current) {
      wasDone.current = true;
      onComplete?.();
    }
  };
  const applyRef = useRef(apply);
  applyRef.current = apply;

  const { items, selfCheck } = progress;
  const store = useMemo(
    () => ({
      states: items,
      set: (key: string, next: ItemState) =>
        applyRef.current({ ...latest.current, items: { ...latest.current.items, [key]: next } }),
    }),
    [items],
  );
  const counts = countStates(spotlight, items);
  const finished = allSettled(spotlight, items);

  return (
    <SpotlightTextProvider vocabulary={vocabulary}>
      <ImageBase value={spotlight.lesson_uid}>
        <StoreProvider value={store}>
          <div className="kspot" data-kind={spotlight.kind ?? 'read'}>
            {/* 抽屜要在 ks-wrap 外面：ks-wrap 是 container，裡面的 position: fixed 會被它框住 */}
            {reading && spotlight.passage && <PassageDrawer passage={spotlight.passage} onClose={() => setReading(false)} />}
            <div className="ks-wrap">
              <header className="ks-hero">
                <h2 className="ks-hero-spot">
                  <span className="ks-lamp" aria-hidden="true" />
                  {spotlight.spotlight ? <Rich raw={spotlight.spotlight} /> : '閱讀聚光燈'}
                </h2>
                {spotlight.strategy && (
                  <p className="ks-hero-strategy">
                    <Rich raw={spotlight.strategy} />
                  </p>
                )}
                {spotlight.intro && (
                  <p className="ks-hero-intro">
                    <Rich raw={spotlight.intro} />
                  </p>
                )}
                <div className="ks-howto">
                  <strong>
                    <Ui k="howtoTitle" />
                  </strong>
                  <span>
                    <Ui k="howto" />
                  </span>
                </div>
              </header>
              <div className="ks-layout">
                <div className="ks-side">
                  <Summary counts={counts} onOpenPassage={spotlight.passage ? () => setReading(true) : undefined} />
                </div>
                <div className="ks-main">
                  {spotlight.sections.map((section, i) => (
                    <Section key={i} section={section} open={sectionOpen(spotlight, i, items)} />
                  ))}
                  {finished && (
                    <section className="ks-finish">
                      <h3>
                        🎉 <Ui k="finishTitle" />
                      </h3>
                      {spotlight.takeaway && (
                        <p className="ks-takeaway">
                          <Rich raw={spotlight.takeaway} />
                        </p>
                      )}
                      {!!spotlight.selfCheck?.length && (
                        <div className="ks-selfcheck">
                          <p>
                            <Ui k="selfCheckTitle" />
                          </p>
                          <ul>
                            {spotlight.selfCheck.map((line, i) => (
                              <li key={i}>
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={selfCheck.includes(i)}
                                    onChange={(e) =>
                                      apply({
                                        ...latest.current,
                                        selfCheck: e.target.checked
                                          ? [...latest.current.selfCheck, i]
                                          : latest.current.selfCheck.filter((x) => x !== i),
                                      })
                                    }
                                  />
                                  <span>
                                    <Rich raw={line} />
                                  </span>
                                </label>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {counts.ask > 0 && (
                        <p className="ks-note">
                          <Ui k="finishNote" />
                        </p>
                      )}
                    </section>
                  )}
                </div>
              </div>
            </div>
          </div>
        </StoreProvider>
      </ImageBase>
    </SpotlightTextProvider>
  );
};

export default InteractiveSpotlight;
