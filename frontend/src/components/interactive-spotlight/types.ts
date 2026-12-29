/**
 * 互動聚光燈的資料形狀。
 *
 * 內容由 `scripts/build_interactive_spotlight.py` 從產品端編的課次資料轉出來，欄位名稱照來源，
 * 只多了兩樣：每一題的 `key`（學生作答存在這個名字底下）、圈選題切好的 `tokens`。
 */

export interface Fig {
  src: string;
  caption?: string;
  alt?: string;
  size?: 's' | 'l';
}

export interface Reading {
  title?: string;
  text: string | string[];
  source?: string;
}

/** 把大問題拆小的選擇題，放在最後一層提示裡 */
export interface HintChoice {
  prompt: string;
  options: string[];
  answer: number;
  why?: Record<string, string>;
  then?: string;
}
export type Hint = string | { choice: HintChoice };

export interface ChartBar {
  label: string;
  value: number;
  text?: string;
  edit?: boolean;
  start?: number;
  showValue?: boolean;
}

export interface ChartSpec {
  kind: 'bar' | 'pie';
  title?: string;
  // 長條圖
  bars?: ChartBar[];
  max?: number;
  step?: number;
  unit?: string;
  xLabel?: string;
  yLabel?: string;
  // 圓形圖
  slices?: number;
  tickLabels?: boolean;
  label?: string;
  value?: number;
  edit?: boolean;
  start?: number;
  target?: number;
  /** 逐步示範：每一步的說明 */
  demo?: string[];
}

interface Base {
  key: string;
  label?: string;
  prompt?: string;
  hints?: Hint[];
  explain?: string;
  reading?: string | Reading;
  image?: Fig | Fig[];
  figure?: ChartSpec;
}

interface FollowUp {
  followups?: string[];
  closing?: string;
  perspectives?: string[];
}

export interface ChoiceItem extends Base, FollowUp {
  type: 'choice';
  options: string[];
  /** 單選是數字、複選是陣列；沒有就是沒有標準答案的題目 */
  answer?: number | number[];
  multi?: boolean;
  layout?: 'row' | 'col';
  optionHints?: Record<string, string>;
}

export interface MarkItem extends Base {
  type: 'mark';
  text: string;
  /** [字數, 0=標點不能點 1=可以點 2=要找的] */
  tokens: [number, 0 | 1 | 2][];
  unit?: 'char' | 'clause' | 'sentence';
  style?: 'underline' | 'strike';
}

export interface InlineItem extends Base {
  type: 'inline';
  text: string;
}

export interface TableCell {
  t: string;
  span?: number;
  rows?: number;
  head?: boolean;
}

export interface TableItem extends Base {
  type: 'table';
  caption?: string;
  headers?: string[];
  rowHeader?: boolean;
  rows: (string | TableCell)[][];
}

export interface TextItem extends Base {
  type: 'text';
  rows?: number;
  frame?: string;
  placeholder?: string;
  minChars?: number;
  accept?: (string | string[])[];
  reject?: { any: string[]; hint: string }[];
}

export interface OpenItem extends Base, FollowUp {
  type: 'open';
  rows?: number;
  frame?: string;
  placeholder?: string;
  minChars?: number;
}

export interface OrderItem extends Base {
  type: 'order';
  /** 照正確順序寫的 */
  items: string[];
}

export interface SortItem extends Base {
  type: 'sort';
  categories: string[];
  items: { t: string; c: number }[];
}

export interface ChartItem extends Base {
  type: 'chart';
  chart: ChartSpec;
  tolerance?: number;
}

export type LeafItem =
  | ChoiceItem
  | MarkItem
  | InlineItem
  | TableItem
  | TextItem
  | OpenItem
  | OrderItem
  | SortItem
  | ChartItem;

export interface GroupItem extends Omit<Base, 'key' | 'hints' | 'explain'> {
  type: 'group';
  parts: SpotlightItem[];
  /** 做完上一步才出現下一步（後面的題目會透露前面的答案） */
  sequential?: boolean;
}

export type SpotlightItem = LeafItem | GroupItem;

export interface SpotlightSection {
  title: string;
  guide?: string;
  steps?: string[];
  example?: { title?: string; text: string | string[]; image?: Fig | Fig[] };
  exampleOpen?: boolean;
  reading?: string | Reading;
  image?: Fig | Fig[];
  chart?: ChartSpec;
  charts?: ChartSpec[];
  items: SpotlightItem[];
  tip?: string;
  lockUntilPrev?: boolean;
  text_ref?: string;
}

export type PassagePara = string | { h: string } | { note: string } | { img: Fig } | { chart: ChartSpec };

export interface InteractiveSpotlight {
  lesson_uid: string;
  kind?: 'read' | 'char' | 'classical';
  spotlight?: string;
  strategy?: string;
  intro?: string;
  passage?: { title?: string; paras: PassagePara[] };
  sections: SpotlightSection[];
  sectionsInOrder?: boolean;
  takeaway?: string;
  selfCheck?: string[];
}

// ── 作答 ────────────────────────────────────────────────────────────────

/** 句中的一格：填空是文字，選擇是選了第幾個 */
export type SlotAnswer = string | number[];
export type Answer = string | number[] | SlotAnswer[];

/** 一題的作答狀態。全部可以存成 JSON，重新整理之後畫面要能原樣回來。 */
export interface ItemState {
  /** 畫面上現在的答案 */
  a?: Answer;
  /** 上一次按「檢查」時的答案；回饋的文字由它重新算出來 */
  chk?: Answer;
  /** 第一次按「檢查」時的答案（成績單用） */
  first?: Answer;
  /** 看了幾層提示 */
  lv?: number;
  /** 完成了：自己完成／看提示完成 */
  st?: 'solo' | 'hinted';
  /** 提示用完還是不對，做了 🙋 記號 */
  ask?: boolean;
  /** 提示裡的小選擇題：第幾層提示 → 選過哪些 */
  mini?: Record<string, number[]>;
  /** 已經送出的追問回答 */
  fu?: string[];
  /** 正在寫的追問回答 */
  fd?: string;
}

export type ItemStates = Record<string, ItemState>;
