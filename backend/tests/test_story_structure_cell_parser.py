"""Unit tests for story_structure_cell_parser."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.story_structure_cell_parser import (
    cell_to_structure_fields,
    fill_blanks_in_text,
    parse_checkbox_options,
)


def test_parse_checkbox_g8_style():
    raw = "□①南島語族可能最早是從菲律賓出發的 ②南島語族可能最早是從臺灣出發的 □③南島語族可能最早是從印尼出發的"
    parsed = parse_checkbox_options(raw)
    assert parsed is not None
    assert parsed["correct_options"] == [1]


def test_cell_label_blank():
    row = cell_to_structure_fields("設置【 哺乳室 】", "目的說明")
    assert row["interactive_type"] == "fill_blank"
    assert row.get("blank_in_label") is True


def test_fill_blanks_template():
    out = fill_blanks_in_text("朝著__邁進", [{"answer": "平等"}])
    assert "【 平等 】" in out


def test_label_blanks_fill_blank():
    row = cell_to_structure_fields(
        "朝著【 性別平等 】的目標更邁進",
        "",
    )
    assert row["interactive_type"] == "fill_blank"
    assert row.get("blank_in_label") is True
    assert row.get("hint") == "性別平等"


def test_value_fill_blank():
    row = cell_to_structure_fields("標題", "答案在【 哺乳室 】")
    assert row["interactive_type"] == "fill_blank"
    assert row.get("hint") == "哺乳室"


def test_text_in_round_brackets_is_a_printed_note_not_a_blank():
    """`（有字）` 是老師印的說明，不是空格；只有空的 `（　）` 才是（#4205）。

    以前兩種都當空格，那是第一版抽取器的記法。現行教材 659 個有字的圓括號沒有一個
    是空格，照轉的結果是畫面上沒有輸入框、計數卻算進去 → 學生永遠交不出去。
    """
    row = cell_to_structure_fields("起因（第一段）", "代表隊（備戰東京奧運）加強訓練")
    assert row["interactive_type"] == "display"
    assert row["value"] == "代表隊（備戰東京奧運）加強訓練"

    row = cell_to_structure_fields("起因（第一段）", "代表隊（備戰東京奧運）加強（　）")
    assert row["interactive_type"] == "fill_blank"
    assert len(row["blank_hints"]) == 1


def test_checkbox_circled_options():
    text = "□①錯誤選項 ②正確選項"
    parsed = parse_checkbox_options(text)
    assert parsed is not None
    assert len(parsed["options"]) == 2
    assert parsed["correct_options"] == [1]

    row = cell_to_structure_fields("問題", text)
    assert row["interactive_type"] == "checkbox"
    assert row["correct_options"] == [1]
