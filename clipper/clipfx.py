"""Per-clip extras that are plain code (no AI calls, almost no CPU):

- Jump cuts: pauses longer than SILENCE_GAP seconds are removed, using the word timings.
- Sound hits: a fixed list of trigger words plays a sound from the clip's theme on that word.
- Emphasis captions: numbers, ALL-CAPS words and a fixed list of words are coloured in the caption.

Each one is a clip option ("jump_cuts", "sound_hits", "emphasis"). Turn one off and regenerate the clip.
"""
from __future__ import annotations

import random
import re
from typing import Optional, Sequence

SILENCE_GAP = 0.4   # a pause longer than this (seconds) is cut out
CUT_PAD = 0.1       # speech keeps this much room before and after each cut
HIT_MIN_GAP = 1.0   # two sound hits in one clip are at least this far apart
MAX_HITS = 6        # most sound hits in one clip
HIT_LEAD = 0.3      # no sound hit in the first moment of a clip

# Trigger word -> the tag of the sounds used for it. A word with no tagged sound in the theme uses any sound.
HIT_CATEGORY = {
    "money": "money", "cash": "money", "dollar": "money", "dollars": "money", "rich": "money",
    "price": "money", "paid": "money", "pay": "money",
    "wow": "wow", "whoa": "wow", "omg": "wow", "crazy": "wow", "insane": "wow", "amazing": "wow",
    "unbelievable": "wow",
    "no": "no", "nope": "no", "never": "no",
    "bro": "bro", "bruh": "bro", "dude": "bro",
    "punch": "fight", "punched": "fight", "kick": "fight", "kicked": "fight", "slap": "fight",
    "fight": "fight", "fighting": "fight", "hit": "fight",
}

# Words that get the emphasis colour (numbers and ALL-CAPS words are always emphasised).
EMPHASIS_WORDS = {
    "never", "always", "free", "secret", "money", "win", "best", "worst", "biggest", "stop", "now", "new",
    "only", "today", "proof", "truth", "mistake", "love", "hate", "fastest", "easiest",
}

EMPHASIS_TAG = "{\\c&H00FFFF&}"  # yellow in ASS (blue, green, red order)
EMPHASIS_END = "{\\c}"            # back to the style's colour


def _clean(word: str) -> str:
    return re.sub(r"[^a-z0-9]", "", word.lower())


def is_emphasis(word: str) -> bool:
    raw = (word or "").strip()
    if not raw:
        return False
    if re.search(r"\d", raw):
        return True
    letters = re.sub(r"[^A-Za-z]", "", raw)
    if len(letters) >= 2 and letters.isupper():
        return True
    return _clean(raw) in EMPHASIS_WORDS


def jump_cut(parts: Sequence[tuple[float, float]], sources: Optional[Sequence[int]],
             words: Optional[Sequence[dict]]) -> tuple[list[tuple[float, float]], Optional[list[int]]]:
    """Cut pauses longer than SILENCE_GAP out of each part. `sources` (one per part, for several videos)
    is carried along. Parts with no speech are removed. With no word timings at all, nothing changes."""
    parts = list(parts)
    if not words or not any(_overlaps(words, a, b) for a, b in parts):
        return parts, (list(sources) if sources is not None else None)
    out: list[tuple[float, float]] = []
    out_sources: list[int] = []
    for i, (a, b) in enumerate(parts):
        src = sources[i] if sources is not None else 0
        inside = sorted((w for w in words if w["end"] > a and w["start"] < b), key=lambda w: w["start"])
        if not inside:
            continue
        seg_start = max(a, inside[0]["start"] - CUT_PAD)
        seg_end = inside[0]["end"]
        for w in inside[1:]:
            if w["start"] - seg_end > SILENCE_GAP:
                out.append((seg_start, min(b, seg_end + CUT_PAD)))
                out_sources.append(src)
                seg_start = max(a, w["start"] - CUT_PAD)
            seg_end = max(seg_end, w["end"])
        out.append((seg_start, min(b, seg_end + CUT_PAD)))
        out_sources.append(src)
    return out, (out_sources if sources is not None else None)


def _overlaps(words: Sequence[dict], a: float, b: float) -> bool:
    return any(w["end"] > a and w["start"] < b for w in words)


def hit_times(words: Optional[Sequence[dict]], parts: Sequence[tuple[float, float]],
              lead: float = 0.0) -> list[tuple[float, str]]:
    """Where each trigger word starts on the joined clip timeline (an intro of `lead` seconds comes first).
    Returns (seconds, category), spaced by HIT_MIN_GAP and capped at MAX_HITS."""
    if not words:
        return []
    spans = []
    offset = lead
    for a, b in parts:
        spans.append((a, b, offset))
        offset += b - a
    found: list[tuple[float, str]] = []
    for w in words:
        category = HIT_CATEGORY.get(_clean(w.get("word", "")))
        if not category:
            continue
        for a, b, off in spans:
            if a <= w["start"] < b:
                t = off + (w["start"] - a)
                if t >= lead + HIT_LEAD:
                    found.append((t, category))
                break
    out: list[tuple[float, str]] = []
    for t, category in sorted(found):
        if out and t - out[-1][0] < HIT_MIN_GAP:
            continue
        out.append((t, category))
        if len(out) >= MAX_HITS:
            break
    return out


def hit_placements(hits: Sequence[tuple[float, str]], rows: Sequence[dict], seed: str) -> list[dict]:
    """Choose a sound for each hit. `rows` are the theme's sound rows (id, duration, tags_json)."""
    import json

    if not rows:
        return []
    rng = random.Random(seed)
    out = []
    for t, category in hits:
        tagged = [r for r in rows if category in (json.loads(r.get("tags_json") or "[]"))]
        row = rng.choice(tagged or list(rows))
        out.append({"effect_id": row["id"], "kind": "sound", "at": round(t, 3),
                    "duration": float(row.get("duration") or 1.0)})
    return out
