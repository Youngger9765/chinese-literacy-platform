/** 題目以外的東西：圖片、短文、課文抽屜 */
import React, { useEffect, useRef } from 'react';
import { ChartDemo } from './Chart';
import { Rich, Ui } from './text';
import type { Fig, InteractiveSpotlight, Reading } from './types';

const LessonContext = React.createContext('');
export const ImageBase = LessonContext.Provider;

export const Figures: React.FC<{ image: Fig | Fig[] | undefined }> = ({ image }) => {
  const uid = React.useContext(LessonContext);
  if (!image) return null;
  return (
    <div className="ks-figs">
      {(Array.isArray(image) ? image : [image]).map((f) => (
        <figure key={f.src} className={`ks-fig${f.size ? ` ks-fig-${f.size}` : ''}`}>
          <img src={`/spotlight-interactive/${uid}/${f.src}`} alt={f.alt ?? (f.caption ? '' : '圖片')} loading="lazy" />
          {f.caption && (
            <figcaption>
              <Rich raw={f.caption} />
            </figcaption>
          )}
        </figure>
      ))}
    </div>
  );
};

export const Paragraphs: React.FC<{ text: string | string[] }> = ({ text }) => (
  <>
    {(Array.isArray(text) ? text : [text]).map((p, i) => (
      <p key={i}>
        <Rich raw={p} />
      </p>
    ))}
  </>
);

export const ReadingBox: React.FC<{ reading: string | Reading | undefined }> = ({ reading }) => {
  if (!reading) return null;
  const r = typeof reading === 'string' ? { text: reading } : reading;
  return (
    <div className="ks-reading">
      {r.title && (
        <div className="ks-reading-t">
          <Rich raw={r.title} />
        </div>
      )}
      <Paragraphs text={r.text} />
      {r.source && (
        <div className="ks-reading-s">
          <Rich raw={r.source} />
        </div>
      )}
    </div>
  );
};

/** 可以打開收起的一塊。⛔ 不用 <details>：空白鍵在這個網站是「切換注音」，會搶走它的開關 */
export const Disclosure: React.FC<{ title: React.ReactNode; open?: boolean; className?: string; children: React.ReactNode }> = ({
  title,
  open: initial = false,
  className = '',
  children,
}) => {
  const [open, setOpen] = React.useState(initial);
  const id = React.useId();
  return (
    <div className={`ks-disclosure ${className}`}>
      <button type="button" className="ks-disclosure-b" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span> {title}
      </button>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
};

export const PassageDrawer: React.FC<{ passage: NonNullable<InteractiveSpotlight['passage']>; onClose: () => void }> = ({
  passage,
  onClose,
}) => {
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
      // 開著的時候焦點留在裡面；裡面能聚焦的只有關閉鈕
      if (e.key === 'Tab') {
        e.preventDefault();
        closeRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      back?.focus?.();
    };
  }, []);

  let n = 0;
  return (
    <div className="ks-drawer" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="ks-drawer-in" role="dialog" aria-modal="true" aria-label={`課文：${passage.title ?? ''}`}>
        <div className="ks-drawer-h">
          <h3>
            📖 {passage.title ? <Rich raw={passage.title} /> : <Ui k="passage" />}
          </h3>
          <button ref={closeRef} type="button" className="ks-x" aria-label="關閉課文" onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="ks-drawer-b">
          {passage.paras.map((p, i) => {
            if (typeof p === 'string') {
              n += 1;
              return (
                <div key={i} className="ks-ps">
                  <span className="ks-pn">{n}</span>
                  <p>
                    <Rich raw={p} />
                  </p>
                </div>
              );
            }
            if ('img' in p) return <Figures key={i} image={p.img} />;
            if ('chart' in p) return <ChartDemo key={i} spec={p.chart} />;
            if ('note' in p) {
              return (
                <p key={i} className="ks-ps-note">
                  <Rich raw={p.note} />
                </p>
              );
            }
            return (
              <h4 key={i} className="ks-ps-h">
                <Rich raw={p.h} />
              </h4>
            );
          })}
        </div>
      </aside>
    </div>
  );
};
