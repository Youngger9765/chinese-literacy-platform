---
spec_id: learning.interactive_spotlight
module: interactive-spotlight
title: 互動聚光燈 — 產品端重新設計的閱讀聚光燈（168 課）
stability: active
canonical_source: backend/app/services/interactive_spotlight.py
owns_code:
  - backend/app/services/interactive_spotlight.py
  - scripts/build_interactive_spotlight.py
  - scripts/interactive_spotlight/
  - frontend/src/components/interactive-spotlight/
owns_data:
  - backend/data/spotlight_interactive/*.json
  - frontend/public/spotlight-interactive/
spec_tests:
  - backend/specs/test_interactive_spotlight_spec.py
related_issues: [2205, 4081, 4087, 4181, 4186]
source_meetings: []
last_reviewed: 2026-12-29
owner: young
---

# interactive_spotlight — 互動聚光燈

聚光燈這一步（step id `spotlight`）有兩套內容。這一課有互動聚光燈就用它，沒有就照舊用
`spotlight_v2`（見 `specs/modules/spotlight_v2/INTENT.md`）。

還在用舊版的有四課：G5-L17、G6-L22、G9-L15、G9-L23（產品端還沒重新設計）。

## 原則

這三條是設計本身，改程式時不要「順手優化」掉：

1. **答錯不給答案。** 依序給最多三層提示；提示用完就做 🙋 記號，請學生帶著想法去問老師，
   而且放行到下一題 —— 沒有人會卡死。存檔與成績單也不附標準答案（`correctAnswer: null`）。
2. **自己完成**（⭐ 沒看提示）和**看提示完成**（💡）分開算。
3. **開放題不判對錯**，用追問請學生說得更完整；不進成績。

判斷全部是關鍵詞比對，不呼叫 AI。

## 內容從哪裡來

來源是產品端自己編的課次資料（在 repo 之外），**不是**從學習單 DOCX 抽出來的：題目拆成小步，
另外寫了提示和選錯時的回饋。所以它**不在** `data/lessons/` 底下，也**不受**
`content_fidelity_attest.py`（對原稿逐字驗）管。內容對不對由產品端負責。

更新內容（兩步都要做，順序不能反）：

```bash
python scripts/build_interactive_spotlight.py --src <課次資料的資料夾> --images
python backend/scripts/generate_interactive_spotlight_zhuyin.py
```

- 學生的作答存在每一題的 `key` 底下。`key` 由題目內容算出來：題目或答案改了，那一題重新作答；
  只改提示、說明、編號，作答照舊。
- 圈選題在轉檔時就切好詞（`tokens`），每一台裝置能點的範圍都一樣。
- 注音由 `generate_interactive_spotlight_zhuyin.py` 產生，讀音規則歸 `zhuyin` 模組管（`specs/modules/zhuyin/INTENT.md`）。
- 介面上固定的話全部在 `uiText.json`。**改了要重跑注音**，不然那一句會退回字型預設讀音（測試會紅）。
- 一課兩篇、各有一個聚光燈步驟時（目前只有 G8-L13），大題的 `text_ref` 指到課文代號，
  後端依篇次拆開，走 `repeat_rounds`。

## 規則跟產品端原版不同的地方

| 不同 | 為什麼 |
|---|---|
| 短填空多寫的字含「不／沒／非／無／未／別」就不算對 | 原本「不難過」會被當成「難過」 |
| 做了 🙋 記號之後自己答對，記號會拿掉 | 老師要找的是還卡著的題目 |
| 排序題的起始順序固定，不是每次重新洗牌 | 重新整理之後畫面要一樣 |

## 跟其他地方的接點

- 存進 `step_data.spotlight`，`renderer: 'spotlight_interactive'`；`firstFeedback`／`feedback`／
  `answerLog`／`allDone` 跟舊版同一組欄位，成績單與折線圖不用另外處理。
- 新舊兩版的作答不互通。舊版做完的學生打開新版，題目從頭開始，但不會被退回未完成。
- 含答案，只給登入的人（`_ANON_WITHHELD_FIELDS`，#4181）。
- 開關：`VITE_INTERACTIVE_SPOTLIGHT=false` 整個退回舊版；單一瀏覽器比對用
  localStorage `flag_INTERACTIVE_SPOTLIGHT`。

## 契約

| 驗什麼 | 在哪裡 |
|---|---|
| 對到正確的課、題目格式、圖片都在、每句都有注音、匿名拿不到 | `backend/specs/test_interactive_spotlight_spec.py` |
| 168 課每一題都做得完、答錯會放行、存檔讀得回來、畫得出來 | `frontend/src/components/interactive-spotlight/__tests__/allLessons.test.tsx` |
