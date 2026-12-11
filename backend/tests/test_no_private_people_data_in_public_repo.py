"""Intern evaluations must never live in this public repo.

`frontend/public/` is published verbatim to the production site, so anything
there is downloadable without login. Evaluations live in the private repo.
"""

import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCANNED = ("frontend/public", "docs")
EVALUATION_KEYS = {"skills", "lastReview"}


def _evaluation_files(root: Path) -> list[str]:
    hits = []
    for folder in SCANNED:
        for path in (root / folder).rglob("*.json"):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except ValueError:
                continue
            if isinstance(data, dict) and EVALUATION_KEYS <= data.keys():
                hits.append(path.relative_to(root).as_posix())
    return sorted(hits)


def test_detector_finds_an_evaluation_file(tmp_path):
    target = tmp_path / "docs" / "someone.json"
    target.parent.mkdir(parents=True)
    target.write_text(json.dumps({"skills": {}, "lastReview": "2026-01-01"}))
    assert _evaluation_files(tmp_path) == ["docs/someone.json"]


def test_no_intern_evaluations_in_public_repo():
    assert _evaluation_files(REPO_ROOT) == []
