"""
Persistent audit of every holdout reveal.

THE PROBLEM
===========
`split.py::Holdout` refuses a second `reveal()` -- but only within one process.
Start the script again and you get a fresh object with a fresh single-use
counter. So "evaluated exactly once" was true per run and false in practice:
run the grid five times and you have looked at the holdout five times, which is
exactly the thing the locked holdout exists to prevent.

Nothing here tries to BLOCK a re-run. Re-running after fixing a bug is
legitimate, and a guard that refuses would just be deleted the first time it was
inconvenient. What this module does is make the history visible: every reveal is
appended, so a second look cannot happen quietly. The file is the evidence.

That is the same principle as the rest of the project: not "trust me", but
"here is the record, check it".
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path


def record_reveal(
    path: Path,
    *,
    ticker: str,
    candidate: str,
    reason: str,
    result: dict[str, object],
) -> None:
    """Append one reveal to the audit file."""
    entry = {
        "revealed_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "ticker": ticker,
        "candidate": candidate,
        "reason": reason,
        "result": result,
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def previous_reveals(path: Path) -> dict[str, int]:
    """
    How many times each ticker's holdout has been revealed before now.

    Returns a mapping of ticker -> count. A ticker absent from the mapping has
    never been revealed. A truncated line is skipped rather than raising: an
    interrupted write must not make the history unreadable.
    """
    counts: dict[str, int] = {}
    if not path.exists():
        return counts
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        ticker = entry.get("ticker")
        if isinstance(ticker, str):
            counts[ticker] = counts.get(ticker, 0) + 1
    return counts
