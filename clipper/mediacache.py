"""A shared cache of link sources and their transcripts.

When a link has been downloaded before, any project with the same link (from any account) reuses
the saved copy and its transcript instead of downloading and transcribing again. Entries are keyed by
the YouTube video ID, or by the exact URL for a direct file link. Copies live under `media/`, not
under the project's `uploads/` folder, so deleting a project does not remove a copy other projects use.
"""
from __future__ import annotations

import hashlib
import re
from typing import Optional

from .db import dumps, loads, now_iso

_YOUTUBE = re.compile(
    r"(?:youtube\.com/(?:watch\?(?:.*&)?v=|shorts/|embed/|live/)|youtu\.be/)([A-Za-z0-9_-]{11})"
)


def media_id_for(url: Optional[str]) -> Optional[str]:
    """A stable ID for a link, or None when there is nothing to key on."""
    if not url:
        return None
    url = url.strip()
    match = _YOUTUBE.search(url)
    if match:
        return f"yt-{match.group(1)}"
    return "url-" + hashlib.sha256(url.encode("utf-8")).hexdigest()[:32]


def source_key_for(media_id: str, ext: str) -> str:
    return f"media/{media_id}{ext}"


def cached_source(db, media_id: Optional[str]) -> Optional[dict]:
    if not media_id:
        return None
    return db.one("SELECT * FROM media_cache WHERE media_id = ?", (media_id,))


def record_source(db, media_id: str, source_key: str, duration: float, file_size: int) -> None:
    now = now_iso()
    if db.one("SELECT media_id FROM media_cache WHERE media_id = ?", (media_id,)):
        db.run(
            "UPDATE media_cache SET source_key = ?, duration = ?, file_size = ?, updated_at = ? WHERE media_id = ?",
            (source_key, duration, file_size, now, media_id),
        )
    else:
        db.run(
            "INSERT INTO media_cache (media_id, source_key, duration, file_size, transcript_json, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, NULL, ?, ?)",
            (media_id, source_key, duration, file_size, now, now),
        )


def cached_transcript(db, media_id: Optional[str]) -> Optional[dict]:
    row = cached_source(db, media_id)
    if row is None:
        return None
    return loads(row.get("transcript_json"), None)


def record_transcript(db, media_id: str, source_key: str, engine: str, language, segments, words) -> None:
    payload = dumps({"engine": engine, "language": language, "segments": segments, "words": words})
    now = now_iso()
    if db.one("SELECT media_id FROM media_cache WHERE media_id = ?", (media_id,)):
        db.run("UPDATE media_cache SET transcript_json = ?, updated_at = ? WHERE media_id = ?",
               (payload, now, media_id))
    else:
        db.run(
            "INSERT INTO media_cache (media_id, source_key, duration, file_size, transcript_json, created_at, updated_at) "
            "VALUES (?, ?, NULL, NULL, ?, ?, ?)",
            (media_id, source_key, payload, now, now),
        )
