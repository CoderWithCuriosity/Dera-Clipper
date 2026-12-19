"""Pipeline stages. Each job type is one handler. Handlers move the project through the
visible states: acquiring -> preparing_audio -> transcribing -> awaiting_settings ->
planning -> rendering -> done (or failed)."""
from __future__ import annotations
from . import youtubecookies

import logging
import shutil
from pathlib import Path
from typing import Optional
from urllib.parse import unquote, urljoin, urlparse

import httpx

from . import clipfx, mediacache
from .db import dumps, loads, new_id, now_iso
from .mediacache import media_id_for
from .media import MediaError, cover_boxes, frame_size, thumb_key
from .planner import (
    HEURISTIC, MULTI_MIXED_FROM, SOURCE_OFFSET, Moment, assemble_combined, clip_parts, clip_sources, draw_sizes,
    group_highlights, plan_moments, source_of, trim_moment,
)
from .security import SecurityError, check_upload_header, is_platform_link, validate_link
from .services import Services, platform_links_allowed, watermark_covers_allowed
from .transcription import Transcript, TranscriptionError

log = logging.getLogger("clipper.pipeline")


class TransientError(RuntimeError):
    """A temporary failure (network, a provider that is down). The job runner retries it."""


# -- helpers ---------------------------------------------------------------------

def _project(svc: Services, project_id: str) -> dict:
    row = svc.db.one("SELECT * FROM projects WHERE id = ?", (project_id,))
    if row is None:
        raise RuntimeError("The project no longer exists")
    return row


def _work_dir(svc: Services, project_id: str) -> Path:
    path = svc.settings.work_dir / project_id
    path.mkdir(parents=True, exist_ok=True)
    return path


def _load_transcript(svc: Services, project_id: str) -> Optional[Transcript]:
    row = svc.db.one("SELECT * FROM transcripts WHERE project_id = ?", (project_id,))
    if row is None:
        return None
    return Transcript(
        engine=row["engine"], language=row["language"],
        segments=loads(row["segments_json"], []), words=loads(row["words_json"], None),
    )


def build_transcription_chain(svc: Services, user_id: str, mode: str) -> list:
    """Ordered (name, engine) pairs. Each one is tried until one succeeds."""
    return svc.transcription_chain(user_id, mode)

def download_platform_link(url: str, work: Path, ffmpeg_location: str, max_bytes: int,
                           cookies_file: Optional[Path] = None) -> Path:
    """Download a YouTube video with yt-dlp. Only a single video is taken (never a playlist),
    capped at 1080p and at the upload size limit. Runs only when the operator has enabled it.

    On YouTube's bot check, refresh the cookies from the persistent Chromium profile (via
    Puppeteer) and retry once. Any other failure is raised as before.
    """
    try:
        import yt_dlp
    except ImportError as exc:
        raise MediaError("yt-dlp is not installed on this server. Run: pip install yt-dlp") from exc

    def _run(cookie_path: Optional[Path]) -> Path:
        template = str(work / "platform.%(ext)s")
        options = {
            # YouTube serves video and audio as separate streams, so merge them (needs FFmpeg).
            "format": "bv*[ext=mp4][height<=1080]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
            "merge_output_format": "mp4",
            "outtmpl": template,
            "noplaylist": True,
            "max_filesize": max_bytes,
            "ffmpeg_location": ffmpeg_location,
            "retries": 2,
            "socket_timeout": 60,
            "quiet": True,
            "no_progress": True,
            "no_warnings": True,
            "restrictfilenames": True,
        }
        if cookie_path and Path(cookie_path).is_file():
            options["cookiefile"] = str(cookie_path)
        with yt_dlp.YoutubeDL(options) as ydl:
            # A live stream that is still going never ends, so the download would hold a worker slot
            # forever. Check first and refuse it. A stream that has finished can still be used.
            info = ydl.extract_info(url, download=False) or {}
            if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming"):
                raise MediaError("This is a live stream that has not finished. Use a video that has finished.")
            ydl.download([url])
        found = sorted(work.glob("platform.*"))
        found = [f for f in found if f.suffix.lower() in (".mp4", ".mov", ".webm", ".mkv")]
        if not found:
            raise MediaError("The download finished but no video file was found")
        return found[0]

    try:
        return _run(cookies_file)
    except yt_dlp.utils.DownloadError as exc:
        message = str(exc).replace("ERROR: ", "")
        if not youtubecookies.is_bot_check_error(message):
            # Not the bot check: refreshing cookies would not help, so raise as before.
            raise MediaError("YouTube did not return this video: " + message[:240]) from exc
        log.warning("YouTube bot check hit; refreshing cookies from the persistent profile")
        try:
            count = youtubecookies.refresh(
                _youtube_profile_dir(),
                cookies_file or _default_cookies_path(),
                work_root=work,
            )
            log.info("Refreshed %d YouTube cookies; retrying the download once", count)
        except youtubecookies.RefreshError as refresh_exc:
            log.warning("Could not refresh YouTube cookies: %s", refresh_exc)
            raise MediaError("YouTube did not return this video: " + message[:240]) from exc
        try:
            return _run(cookies_file or _default_cookies_path())
        except yt_dlp.utils.DownloadError as retry_exc:
            raise MediaError("YouTube did not return this video: "
                             + str(retry_exc).replace("ERROR: ", "")[:240]) from retry_exc


def _youtube_profile_dir() -> Path:
    """Where the logged-in Chromium profile lives on the server."""
    import os
    return Path(os.environ.get("CLIPPER_YOUTUBE_PROFILE_DIR", "/var/lib/clipper/youtube-profile"))


def _default_cookies_path() -> Path:
    """The cookies file the app was configured to use (same one the upload endpoint writes)."""
    from .config import load_settings
    return load_settings().youtube_cookies_file

def download_link(url: str, dst: Path, max_bytes: int) -> None:
    """Stream a direct media link to disk. Every redirect hop is checked against the same
    rules as the first URL, so a redirect cannot point the server at its own network."""
    current = validate_link(url)
    for _ in range(5):
        try:
            with httpx.stream("GET", current, follow_redirects=False, timeout=60,
                              headers={"User-Agent": "AIClipper/1.0"}) as resp:
                if resp.is_redirect:
                    current = validate_link(urljoin(current, resp.headers.get("location", "")))
                    continue
                if resp.status_code >= 500:
                    raise TransientError(f"The server returned HTTP {resp.status_code}")
                if resp.status_code >= 400:
                    raise MediaError(f"The link returned HTTP {resp.status_code}")
                ctype = resp.headers.get("content-type", "")
                if "text/html" in ctype:
                    raise MediaError(
                        "This link points to a web page, not a video file. Upload the file instead, "
                        "or use a direct link to the video file."
                    )
                size = 0
                with dst.open("wb") as fh:
                    for chunk in resp.iter_bytes(1 << 20):
                        size += len(chunk)
                        if size > max_bytes:
                            raise MediaError("The video is larger than the upload limit for this mode")
                        fh.write(chunk)
                return
        except httpx.HTTPError as exc:
            raise TransientError(f"Download failed: {exc.__class__.__name__}") from exc
    raise MediaError("The link redirected too many times")


# -- handlers --------------------------------------------------------------------

def handle_download(svc: Services, job: dict) -> None:
    """Acquire the source (download a link, or confirm an upload) and read its duration."""
    pid = job["project_id"]
    p = _project(svc, pid)
    ff = svc.require_ffmpeg()
    work = _work_dir(svc, pid)

    if p["source_type"] == "link":
        max_bytes = svc.settings.upload_max_mb * 1024 * 1024
        mid = media_id_for(p["source_location"])
        cached = mediacache.cached_source(svc.db, mid)
        if cached and svc.storage.exists(cached["source_key"]):
            # Someone already downloaded this link: reuse their saved copy, no download needed.
            svc.set_project(pid, source_key=cached["source_key"], status="acquiring",
                            status_message="Using the copy saved from this link")
            return _finish_download(svc, pid, ff)
        if is_platform_link(p["source_location"]):
            if not platform_links_allowed(svc):
                raise MediaError("YouTube links are turned off on this server")
            svc.set_project(pid, status="acquiring", status_message="Downloading from YouTube")
            local = download_platform_link(p["source_location"], work, ff.binary, max_bytes,
                                           svc.settings.youtube_cookies_file)
            ext = local.suffix.lower()
        else:
            svc.set_project(pid, status="acquiring", status_message="Downloading the video")
            ext = Path(unquote(urlparse(p["source_location"]).path)).suffix.lower()
            if ext not in (".mp4", ".mov", ".webm", ".mkv"):
                ext = ".mp4"
            local = work / f"source{ext}"
            download_link(p["source_location"], local, max_bytes)
        if ext not in (".mp4", ".mov", ".webm", ".mkv"):
            raise MediaError(f"The downloaded file type {ext} is not supported")
        try:
            check_upload_header(local, ext)
        except SecurityError as exc:
            raise MediaError(str(exc)) from exc
        # Shared links are stored once under media/ so every project with the same link can reuse them.
        key = mediacache.source_key_for(mid, ext) if mid else f"uploads/{pid}/source{ext}"
        svc.storage.put_file(key, local)
        svc.set_project(pid, source_key=key)
        _finish_download(svc, pid, ff, media_id=mid)
    else:
        svc.set_project(pid, status="acquiring", status_message="Checking the upload")
        if not _project(svc, pid).get("source_key"):
            raise MediaError("The uploaded file is missing")
        _finish_download(svc, pid, ff)


def _finish_download(svc: Services, pid: str, ff, media_id: Optional[str] = None) -> None:
    """Check the saved source, read its duration, and queue transcription."""
    p = _project(svc, pid)
    local = svc.storage.local_path(p["source_key"])
    info = ff.probe(local)
    if info["duration"] <= 1:
        raise MediaError("The video is too short to make clips from")
    if info["duration"] > svc.settings.max_duration_sec:
        raise MediaError(
            f"The video is longer than the {svc.settings.max_duration_sec // 60}-minute limit for this mode"
        )
    if not info["has_audio"]:
        raise MediaError("This video has no audio track, so there is nothing to transcribe")

    size = local.stat().st_size
    svc.set_project(
        pid, duration=round(info["duration"], 2), file_size=size,
        status="queued", status_message="Ready for transcription",
    )
    if media_id:
        mediacache.record_source(svc.db, media_id, p["source_key"], round(info["duration"], 2), size)
    svc.queue.enqueue(p["user_id"], pid, "transcribe")


def _save_transcript(svc: Services, pid: str, engine: str, language, segments, words) -> None:
    svc.db.run("DELETE FROM transcripts WHERE project_id = ?", (pid,))
    svc.db.run(
        "INSERT INTO transcripts (project_id, segments_json, words_json, engine, language, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (pid, dumps(segments), dumps(words) if words else None, engine, language, now_iso()),
    )


def handle_transcribe(svc: Services, job: dict) -> None:
    pid = job["project_id"]
    p = _project(svc, pid)
    if _load_transcript(svc, pid) is None and p.get("source_type") == "link":
        # The same link was transcribed before (by any project): reuse that transcript.
        reused = mediacache.cached_transcript(svc.db, media_id_for(p["source_location"]))
        if reused:
            _save_transcript(svc, pid, reused.get("engine") or "cache", reused.get("language"),
                             reused.get("segments") or [], reused.get("words"))
    if _load_transcript(svc, pid) is not None:
        svc.set_project(pid, status="awaiting_settings", status_message="Transcript ready. Choose a theme and clip settings.")
        if p.get("parent_id"):
            check_combined(svc, p["parent_id"])
        return

    ff = svc.require_ffmpeg()
    chain = build_transcription_chain(svc, p["user_id"], p.get("transcription_mode") or "local")
    work = _work_dir(svc, pid)
    local = svc.storage.local_path(p["source_key"])

    svc.set_project(pid, status="preparing_audio", status_message="Extracting audio", progress=0.0)
    audio = ff.extract_audio(local, work / "audio.mp3")

    svc.set_project(pid, status="transcribing", status_message="Transcribing", progress=0.0)

    def progress(fraction: float) -> None:
        svc.set_project(pid, progress=round(fraction, 3))

    transcript: Optional[Transcript] = None
    errors: list[str] = []
    for name, engine in chain:
        try:
            engine.check()
            transcript = engine.transcribe(audio, progress=progress)
            if name != "local":
                svc.record_usage(name)
            break
        except TranscriptionError as exc:
            errors.append(f"{name}: {exc}")
            log.warning("Transcription with %s failed: %s", name, exc)
            if name != "local":
                svc.record_usage(name, failed=True)
    if transcript is None:
        audio.unlink(missing_ok=True)
        raise TranscriptionError("No transcription engine could run. " + "; ".join(errors))

    _save_transcript(svc, pid, transcript.engine, transcript.language, transcript.segments, transcript.words)
    if p.get("source_type") == "link" and media_id_for(p["source_location"]):
        mediacache.record_transcript(svc.db, media_id_for(p["source_location"]), p["source_key"],
                                     transcript.engine, transcript.language, transcript.segments,
                                     transcript.words)
    svc.set_project(
        pid, status="awaiting_settings", progress=1.0, transcription_engine=transcript.engine,
        status_message="Transcript ready. Choose a theme and clip settings.",
    )
    audio.unlink(missing_ok=True)  # the extracted audio is temporary
    if p.get("parent_id"):
        check_combined(svc, p["parent_id"])
        return
    _apply_batch_settings(svc, pid)


def quick_theme(project: dict) -> str:
    """What the model is asked for in quick mode: every highlight, each as long as it needs."""
    return (f"{project['title']}: every highlight. Each clip can be as long as the moment needs, "
            f"up to {project['clip_length']:.0f} seconds")


_TITLE_STOP = {"the", "and", "for", "with", "from", "video", "videos", "clip", "clips", "part", "final",
               "copy", "new", "mp4", "mov", "webm", "mkv", "https", "http", "www", "com", "youtu", "youtube",
               "watch", "live", "full", "of", "in", "on", "to", "vs", "is", "at", "by", "highlight",
               "highlights", "game", "match", "week"}


def common_title(titles: list[str]) -> str:
    """A title shared by several videos: the words they all have in common, in the order of the
    first title. Empty when the titles share nothing."""
    import re

    if len(titles) < 2:
        return ""
    words = [re.findall(r"[A-Za-z][A-Za-z']+", t) for t in titles]
    shared = {w.lower() for w in words[0] if len(w) > 2 and w.lower() not in _TITLE_STOP}
    for group in words[1:]:
        shared &= {w.lower() for w in group}
    kept = [w for w in words[0] if w.lower() in shared]
    seen: set[str] = set()
    out = []
    for w in kept:
        if w.lower() not in seen:
            seen.add(w.lower())
            out.append(w)
    return " ".join(out)[:120]


def _source_list(project: dict) -> list[dict]:
    """The videos of a combined project, in the order they were added. Each one's number is its
    place in this list; that number is how its moments are placed on the shared timeline."""
    return (loads(project.get("extras_json"), None) or {}).get("sources") or []


def check_combined(svc: Services, parent_id: str) -> None:
    """Called whenever one video of a combined project finishes or fails. When every video has
    finished, the videos that worked are put on one timeline and the project waits for settings."""
    parent = svc.db.one("SELECT * FROM projects WHERE id = ?", (parent_id,))
    if parent is None or parent["source_type"] != "multi":
        return
    sources = _source_list(parent)
    children = {c["id"]: c for c in svc.db.all("SELECT * FROM projects WHERE parent_id = ?", (parent_id,))}
    finished = ("awaiting_settings", "failed")
    waiting = [s_ for s_ in sources if children.get(s_["id"], {}).get("status") not in finished]
    if waiting:
        if parent["status"] == "transcribing":
            done = len(sources) - len(waiting)
            svc.set_project(parent_id, status_message=f"{done} of {len(sources)} videos are ready")
        return
    # Only one call may combine: the first one moves the project out of 'transcribing'.
    if svc.db.run("UPDATE projects SET status = 'combining' WHERE id = ? AND status = 'transcribing'",
                  (parent_id,)) == 0:
        return
    try:
        segments: list[dict] = []
        words: list[dict] = []
        engine = None
        errors: list[str] = []
        total = 0.0
        for k, src in enumerate(sources):
            child = children.get(src["id"], {})
            row = svc.db.one("SELECT * FROM transcripts WHERE project_id = ?", (src["id"],))
            ok = child.get("status") == "awaiting_settings" and row is not None
            src["ok"] = ok
            src["duration"] = child.get("duration") if ok else None
            src["title"] = child.get("title")
            if not ok:
                errors.append(f"{child.get('title') or 'A video'}: {child.get('error') or 'it could not be used'}")
                continue
            offset = k * SOURCE_OFFSET
            engine = engine or row["engine"]
            for seg in loads(row["segments_json"], []):
                segments.append({**seg, "start": seg["start"] + offset, "end": seg["end"] + offset})
            for word in loads(row["words_json"], None) or []:
                words.append({**word, "start": word["start"] + offset, "end": word["end"] + offset})
            total += float(child.get("duration") or 0)
        extras = loads(parent.get("extras_json"), None) or {}
        extras["sources"] = sources
        if not any(src["ok"] for src in sources):
            svc.db.run("UPDATE projects SET extras_json = ?, updated_at = ? WHERE id = ?",
                       (dumps(extras), now_iso(), parent_id))
            svc.set_project(parent_id, status="failed", error="None of the videos could be used. " + " ".join(errors),
                            status_message="Something went wrong")
            return
        svc.db.run("DELETE FROM transcripts WHERE project_id = ?", (parent_id,))
        svc.db.run(
            "INSERT INTO transcripts (project_id, segments_json, words_json, engine, language, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (parent_id, dumps(segments), dumps(words) if words else None, engine, None, now_iso()),
        )
        usable = sum(1 for src in sources if src["ok"])
        note = f" {len(errors)} could not be used and are left out." if errors else ""
        new_title = None
        if not extras.get("title_given"):
            # Nothing was typed for the project, so name it after what its videos share.
            titles = [children[src["id"]]["title"] for src in sources if src["ok"]]
            new_title = common_title(titles) or "Highlights"
        svc.db.run("UPDATE projects SET extras_json = ?, updated_at = ? WHERE id = ?",
                   (dumps(extras), now_iso(), parent_id))
        fields = dict(status="awaiting_settings", progress=1.0, duration=round(total, 2),
                      transcription_engine=engine, error=None,
                      status_message=f"{usable} videos ready.{note} Choose a theme and clip settings.")
        if new_title:
            fields["title"] = new_title
        svc.set_project(parent_id, **fields)
    except Exception as exc:
        log.exception("Combining project %s failed", parent_id)
        svc.set_project(parent_id, status="failed", error=str(exc)[:1000], status_message="Something went wrong")


def _apply_batch_settings(svc: Services, project_id: str) -> None:
    """If the project belongs to a batch that already has settings, start generating now."""
    from .services import start_generation

    project = _project(svc, project_id)
    if not project.get("batch_id"):
        return
    batch = svc.db.one("SELECT settings_json FROM batches WHERE id = ?", (project["batch_id"],))
    opts = loads(batch["settings_json"], None) if batch else None
    if not opts:
        return
    try:
        start_generation(svc, project, opts)
    except ValueError as exc:
        svc.set_project(project_id, status_message=f"Transcript ready. Batch settings were not applied: {exc}")


CANCEL_MESSAGE = "Generation cancelled. Change the settings if you like, then generate again."


def _plan_cancelled(svc: Services, job: dict) -> bool:
    """True when the user cancelled this planning job (see cancel_generation). A plan that was
    already running may have set the status back to planning after the cancel, so the status is
    put back on the clip settings here, unless another generation has started since."""
    row = svc.db.one("SELECT status FROM jobs WHERE id = ?", (job["id"],))
    if row is None or row["status"] != "cancelled":
        return False
    project_id = job["project_id"]
    active = svc.db.one("SELECT 1 AS x FROM jobs WHERE project_id = ? AND type IN ('plan', 'render') "
                        "AND status IN ('queued', 'running')", (project_id,))
    current = svc.db.one("SELECT status FROM projects WHERE id = ?", (project_id,))
    if active is None and current and current["status"] in ("planning", "rendering"):
        svc.set_project(project_id, status="awaiting_settings", progress=1.0, error=None, status_message=CANCEL_MESSAGE)
    return True


def _drop_clips(svc: Services, clip_ids: list[str]) -> None:
    if clip_ids:
        svc.db.run(f"DELETE FROM clips WHERE id IN ({','.join('?' * len(clip_ids))})", tuple(clip_ids))


def cancel_generation(svc: Services, project_id: str) -> None:
    """Stop planning and rendering for a project and put it back on its clip settings.
    Queued plan and render jobs are marked cancelled, so no worker takes them. A plan that is
    already running checks before it saves clips, and a render whose clip is gone stops."""
    svc.db.run(
        "UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE project_id = ? "
        "AND type IN ('plan', 'render') AND status IN ('queued', 'running')", (now_iso(), project_id),
    )
    svc.db.run("DELETE FROM clips WHERE project_id = ?", (project_id,))
    svc.set_project(project_id, status="awaiting_settings", progress=1.0, error=None, status_message=CANCEL_MESSAGE)


def handle_plan(svc: Services, job: dict) -> None:
    pid = job["project_id"]
    p = _project(svc, pid)
    transcript = _load_transcript(svc, pid)
    if transcript is None:
        raise MediaError("There is no transcript yet for this project")

    svc.set_project(pid, status="planning", status_message="Choosing the best moments", progress=0.0)
    providers = svc.llm_providers(p["user_id"])

    def usage(name: str, result) -> None:
        svc.record_usage(name, tokens=result.tokens, rate_limit=result.rate_limit)

    def failure(name: str, _message: str) -> None:
        svc.record_usage(name, failed=True)

    # Mixed highlights: each clip joins several moments, so the planner finds per_clip times as
    # many moments, each one a share of the requested clip length. Single clips use the plain path.
    # Each mixed clip gets a random number of moments between the fewest and the most chosen.
    if p.get("source_type") == "multi":
        return _plan_combined(svc, job, p, transcript, providers, usage, failure)
    most = max(1, int(p.get("moments_per_clip") or 1))
    fewest = min(most, max(1, int(p.get("moments_min") or 1)))
    mixed = most > 1
    if mixed:
        sizes = draw_sizes(fewest, most, p["clip_count"])
        moment_length, wanted = p["clip_length"] / ((fewest + most) / 2), sum(sizes)
        catalog: list[dict] = []  # sound effects and B-roll are added to single-moment clips only
    else:
        sizes = [1] * p["clip_count"]
        moment_length, wanted = p["clip_length"], p["clip_count"]
        catalog = _effects_catalog(svc, p)

    # Quick mode: the title tells the model what the video is about, every highlight is wanted,
    # and the clips are kept in the order they happen.
    quick = bool((loads(p.get("extras_json"), None) or {}).get("quick"))
    theme = quick_theme(p) if quick else p["theme"]
    moments, used = plan_moments(
        transcript.segments, p["duration"], theme, moment_length, wanted,
        providers, effects_catalog=catalog, on_usage=usage, on_failure=failure, highlights=quick,
    )
    if not moments:
        raise MediaError("No clip moments could be found in this video")
    if quick:
        moments.sort(key=lambda m: m.start)
    groups = group_highlights(moments, sizes) if mixed else [[m] for m in moments]

    from .effects import finalize_placements

    if p.get("effects_enabled", 1) and not mixed:
        finalize_placements(
            svc, p["theme"], moments, transcript,
            language_model_answered=used != HEURISTIC, seed=pid,
            library_id=p.get("library_id") or "platform",
        )
    else:
        for m in moments:
            m.effects = []

    if _plan_cancelled(svc, job):
        return
    svc.db.run("DELETE FROM clips WHERE project_id = ?", (pid,))
    extras = loads(p.get("extras_json"), None) or {}
    settings_snapshot = dumps({
        "captions_style": p["captions_style"], "orientation": p["orientation"],
        "resolution": p["resolution"], "mirror": bool(p["mirror"]),
        "logo": loads(p.get("logo_json"), None),
        "bumpers": {"intro": bool(extras.get("intro")), "outro": bool(extras.get("outro"))},
        **clip_extras(extras),
    })
    now = now_iso()
    clip_ids: list[str] = []
    statements = []
    for idx, group in enumerate(groups, start=1):
        clip_id = new_id()
        clip_ids.append(clip_id)
        first = group[0]
        reason = first.reason if len(group) == 1 else " · ".join(m.reason for m in group if m.reason)[:1000]
        score = sum(m.score for m in group) / len(group)
        segments_json = dumps([[m.start, m.end] for m in group]) if mixed else None
        # A first title and description, from the model or from the clip's own words. Later
        # versions are added by the regenerate action and never replace this one.
        from .copy import clip_transcript, write_copy

        copy = write_copy(
            clip_transcript(transcript.segments, [(m.start, m.end) for m in group]), providers, 0,
            on_usage=usage, on_failure=failure,
        )
        texts_json = dumps({"versions": [copy], "active": 0})
        statements.append((
            "INSERT INTO clips (id, project_id, idx, start_sec, end_sec, score, reason, status, provider_used, "
            "settings_json, effects_json, segments_json, texts_json, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)",
            (clip_id, pid, idx, min(m.start for m in group), max(m.end for m in group), round(score, 3),
             reason, used, settings_snapshot, dumps(first.effects), segments_json, texts_json, now, now),
        ))
    svc.db.run_many(statements)
    if _plan_cancelled(svc, job):
        _drop_clips(svc, clip_ids)
        return
    message = f"Rendering {len(clip_ids)} clips"
    if quick:
        svc.set_project(pid, clip_count=len(clip_ids))  # the number of highlights found
        message = f"Found {len(clip_ids)} highlights. Making the clips"
    elif len(clip_ids) < p["clip_count"]:
        if mixed:
            message += f" (only {len(clip_ids)} of {p['clip_count']} could be built from the moments found)"
        else:
            message += (f" (only {len(clip_ids)} of {p['clip_count']} fit without overlapping in this video)")
    svc.set_project(pid, status="rendering", provider_used=used, progress=0.0, status_message=message)
    for clip_id in clip_ids:
        svc.queue.enqueue(job["user_id"], pid, "render", {"clip_id": clip_id})


def _plan_combined(svc: Services, job: dict, p: dict, transcript: Transcript, providers, usage, failure) -> None:
    """Choose moments from every video of a combined project and make the clips.

    With "every video in one clip" on, the first clip joins one moment from each video. Every other
    clip gets as many moments as the clip style allows (from fewest to most) and draws them from
    different videos in turn. A clip with fewer moments than the style needs is left out."""
    pid = p["id"]
    quick = bool((loads(p.get("extras_json"), None) or {}).get("quick"))
    theme = quick_theme(p) if quick else p["theme"]
    sources = _source_list(p)
    usable = [k for k, src in enumerate(sources) if src.get("ok")]
    count = len(usable)
    clip_count = int(p["clip_count"])
    clip_length = float(p["clip_length"])
    merge_all = bool((loads(p.get("extras_json"), None) or {}).get("merge_all", True))
    most = int(p.get("moments_per_clip") or 1)
    fewest = min(most, max(1, int(p.get("moments_min") or most)))
    # The clip style applies to every clip: each clip gets a number of moments from fewest to most.
    mixed = count >= 2 and most > 1
    if count < 2:
        # Only one video worked: plain clips of the requested length, one moment each.
        sizes = [1] * clip_count
        merged = False
    else:
        merged = merge_all
        rest = clip_count - 1 if merged else clip_count
        rest_sizes = draw_sizes(fewest, most, rest) if (mixed and rest) else [1] * rest
        sizes = ([count] if merged else []) + rest_sizes
    # Mixed clips use shorter moments, so each clip still comes out near the requested length.
    moment_length = clip_length / ((fewest + most) / 2) if mixed else clip_length
    # Plan more moments than needed, so the clips can be filled after overlaps are removed.
    wanted = max(clip_count, -(-sum(sizes) // max(1, count)) * 2 + 1)

    # Each video is planned on its own timeline, so the model reads its own times.
    pools: list[list[Moment]] = []
    used = HEURISTIC  # the provider that answered for the first video that had one
    segments_by_source: dict[int, list[dict]] = {}
    for k in usable:
        offset = k * SOURCE_OFFSET
        local = [{**seg, "start": seg["start"] - offset, "end": seg["end"] - offset}
                 for seg in transcript.segments if source_of(seg["start"]) == k]
        segments_by_source[k] = local
        found, name = plan_moments(
            local, float(sources[k].get("duration") or 0), theme, moment_length, wanted,
            providers, effects_catalog=[], on_usage=usage, on_failure=failure, highlights=quick,
        )
        if used == HEURISTIC:
            used = name
        for m in found:
            m.source = k
        pools.append(found)

    clips = assemble_combined(pools, sizes)
    # A clip with fewer moments than the style asks for is left out, except the joined clip,
    # which always holds every video that had a moment.
    minimum = fewest if mixed else 1
    clips = [c for i, c in enumerate(clips) if (merged and i == 0) or len(c) >= minimum]
    if not clips:
        raise MediaError("No clip moments could be found in these videos")
    if merged and clips[0]:
        share = clip_length / len(clips[0])
        for m in clips[0]:
            m.start, m.end = trim_moment(m, segments_by_source[m.source], share)

    from .copy import clip_transcript, write_copy

    if _plan_cancelled(svc, job):
        return
    svc.db.run("DELETE FROM clips WHERE project_id = ?", (pid,))
    extras = loads(p.get("extras_json"), None) or {}
    settings_snapshot = dumps({
        "captions_style": p["captions_style"], "orientation": p["orientation"],
        "resolution": p["resolution"], "mirror": bool(p["mirror"]),
        "logo": loads(p.get("logo_json"), None),
        "bumpers": {"intro": bool(extras.get("intro")), "outro": bool(extras.get("outro"))},
        **clip_extras(extras),
    })
    now = now_iso()
    clip_ids: list[str] = []
    statements = []
    for idx, group in enumerate(clips, start=1):
        clip_id = new_id()
        clip_ids.append(clip_id)
        # Stored as [start, end, source] in each video's own seconds. Captions and copy use the shared timeline.
        segments_json = dumps([[m.start, m.end, m.source] for m in group])
        shared = [(m.source * SOURCE_OFFSET + m.start, m.source * SOURCE_OFFSET + m.end) for m in group]
        length = round(sum(b - a for a, b in shared), 2)
        score = sum(m.score for m in group) / len(group)
        reason = group[0].reason if len(group) == 1 else " · ".join(m.reason for m in group if m.reason)[:1000]
        copy = write_copy(clip_transcript(transcript.segments, shared), providers, 0,
                          on_usage=usage, on_failure=failure)
        texts_json = dumps({"versions": [copy], "active": 0})
        statements.append((
            "INSERT INTO clips (id, project_id, idx, start_sec, end_sec, score, reason, status, provider_used, "
            "settings_json, effects_json, segments_json, texts_json, created_at, updated_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)",
            (clip_id, pid, idx, 0.0, length, round(score, 3), reason, used, settings_snapshot, dumps([]),
             segments_json, texts_json, now, now),
        ))
    svc.db.run_many(statements)
    if _plan_cancelled(svc, job):
        _drop_clips(svc, clip_ids)
        return
    message = f"Rendering {len(clip_ids)} clips from {count} videos"
    if merged and clips and len({m.source for m in clips[0]}) < count:
        message += ". Some videos had no moment that fit in the joined clip"
    if len(clip_ids) < clip_count:
        message += f" (only {len(clip_ids)} of {clip_count} could be built from the moments found)"
    svc.set_project(pid, status="rendering", provider_used=used, progress=0.0, status_message=message)
    for clip_id in clip_ids:
        svc.queue.enqueue(job["user_id"], pid, "render", {"clip_id": clip_id})


def _effects_catalog(svc: Services, project: dict) -> list[dict]:
    """Effects available for the project's theme. Filled in by the effect library."""
    if not project.get("effects_enabled", 1):
        return []
    from .effects import catalog_for_planner

    return catalog_for_planner(svc, project["theme"], project.get("library_id") or "platform") if project.get("theme") else []


def handle_render(svc: Services, job: dict) -> None:
    clip_id = job["payload"].get("clip_id")
    clip = svc.db.one("SELECT * FROM clips WHERE id = ?", (clip_id,))
    if clip is None:
        return
    pid = clip["project_id"]
    p = _project(svc, pid)
    svc.db.run("UPDATE clips SET status = 'rendering', updated_at = ? WHERE id = ?", (now_iso(), clip_id))
    work = _work_dir(svc, pid) / f"clip_{clip['idx']:02d}"
    try:
        ff = svc.require_ffmpeg()
        opts = loads(clip["settings_json"], {})
        orientation = opts.get("orientation", "landscape")
        resolution = opts.get("resolution", "1080p")
        width, height = frame_size(orientation, resolution)
        parts = clip_parts(clip["start_sec"], clip["end_sec"], clip.get("segments_json"))
        multi = p.get("source_type") == "multi"
        transcript = _load_transcript(svc, pid)
        # An intro or outro is joined on, so such a clip takes the joined path too.
        bumpers = opts.get("bumpers") or {}
        intro = _resolve_bumper(svc, p["user_id"], "intro") if bumpers.get("intro") else None
        outro = _resolve_bumper(svc, p["user_id"], "outro") if bumpers.get("outro") else None
        lead = ff.probe(intro)["duration"] if intro is not None else 0.0
        style = opts.get("captions_style", "classic")
        captions = None
        if multi:
            # Each moment is cut from its own video; captions sit on the shared timeline.
            sources = clip_sources(clip["start_sec"], clip.get("segments_json"))
            shared = [(k * SOURCE_OFFSET + a, k * SOURCE_OFFSET + b) for (a, b), k in zip(parts, sources)]
            has_audio = True  # every video in a combined project was checked for audio
            cover = ()  # watermark covers belong to a single video, so they are not used here
        else:
            local = svc.storage.local_path(p["source_key"])
            info = ff.probe(local)
            has_audio = info["has_audio"]
            shared = parts
            sources = None
        words = transcript.words if transcript is not None else None
        # Jump cuts: pauses are removed from the moments before anything else is laid out.
        if opts.get("jump_cuts") and words:
            shared, sources = clipfx.jump_cut(shared, sources, words)
            if multi:
                parts = [(a - k * SOURCE_OFFSET, b - k * SOURCE_OFFSET) for (a, b), k in zip(shared, sources)]
            else:
                parts = list(shared)
        if multi:
            origins = [_source_path(svc, p, k) for k in sources]
        # Sound hits: a theme sound on each trigger word, placed on the joined timeline.
        hit_effects = []
        if opts.get("sound_hits") and words:
            hit_effects = _sound_hit_effects(svc, p, clip_id, words, shared, lead)
        if style != "off" and transcript is not None:
            from .media import build_mix_captions_ass

            captions = build_mix_captions_ass(transcript.segments, transcript.words, shared, width, height, style,
                                              lead=lead, emphasis=bool(opts.get("emphasis")))
        logo = _resolve_logo(svc, p["user_id"], opts.get("logo"), project_id=pid, clip_id=clip_id)
        out = work / "clip.mp4"
        work.mkdir(parents=True, exist_ok=True)
        if multi:
            ff.render_mix(
                origins[0], out, parts, work_dir=work, orientation=orientation, resolution=resolution,
                mirror=bool(opts.get("mirror")), captions=captions, has_audio=has_audio, logo=logo,
                intro=intro, outro=outro, cover=cover, sources=origins, effects=hit_effects,
            )
        elif len(parts) > 1 or intro is not None or outro is not None:
            # Watermark covers are read from the project when a clip is rendered, so the latest
            # areas apply to every clip made or regenerated after they were saved.
            covers = cover_boxes(_saved_covers(svc, p),
                                 info["width"], info["height"])
            ff.render_mix(
                local, out, parts, work_dir=work, orientation=orientation, resolution=resolution,
                mirror=bool(opts.get("mirror")), captions=captions, has_audio=has_audio, logo=logo,
                intro=intro, outro=outro, cover=covers, effects=hit_effects,
            )
        else:
            from .media import Effect

            covers = cover_boxes(_saved_covers(svc, p),
                                 info["width"], info["height"])
            effects = [
                Effect(path=path, kind=e["kind"], at=float(e["at"]), duration=float(e.get("duration", 0)))
                for e, path in _resolve_effects(svc, pid, loads(clip["effects_json"], []), p["theme"],
                                                 clip["end_sec"] - clip["start_sec"])
            ] + hit_effects
            # A jump cut can shorten the one remaining part, so use its own start and end.
            cut_start, cut_end = parts[0] if parts else (clip["start_sec"], clip["end_sec"])
            ff.render_clip(
                local, out, cut_start, cut_end, work_dir=work,
                orientation=orientation, resolution=resolution,
                mirror=bool(opts.get("mirror")), captions=captions, has_audio=has_audio,
                effects=effects, logo=logo, cover=covers,
            )
        key = f"clips/{pid}/clip_{clip['idx']:02d}.mp4"
        svc.storage.put_file(key, out)
        # The old thumbnail was taken from the previous render. The next request makes a new one.
        svc.storage.delete(thumb_key(pid, clip["idx"]))
        svc.storage.delete_prefix(f"thumbs/{pid}/candidates/clip_{clip['idx']:02d}")
        svc.db.run(
            "UPDATE clips SET status = 'done', output_key = ?, error = NULL, updated_at = ? WHERE id = ?",
            (key, now_iso(), clip_id),
        )
    except Exception as exc:
        log.warning("Clip %s failed: %s", clip_id, exc)
        svc.db.run(
            "UPDATE clips SET status = 'failed', error = ?, updated_at = ? WHERE id = ?",
            (str(exc)[:1000], now_iso(), clip_id),
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)
        _update_project_progress(svc, pid)


def clip_extras(extras: dict) -> dict:
    """Jump cuts, sound hits and emphasis captions are all off unless the project turned them on."""
    return {"jump_cuts": bool(extras.get("jump_cuts", False)), "sound_hits": bool(extras.get("sound_hits", False)),
            "emphasis": bool(extras.get("emphasis", False))}


def _sound_hit_effects(svc: Services, project: dict, clip_id: str, words: list, shared: list,
                      lead: float) -> list:
    """Sound effects for the trigger words of one clip, from the project's theme library."""
    from . import clipfx
    from .effects import _rows
    from .media import Effect

    library_id = project.get("library_id") or "platform"
    rows = [r for r in _rows(svc, project["theme"], library_id) if r["kind"] == "sound"]
    hits = clipfx.hit_times(words, shared, lead=lead)
    placements = clipfx.hit_placements(hits, rows, seed=clip_id)
    return [
        Effect(path=path, kind="sound", at=float(e["at"]), duration=float(e.get("duration", 0)))
        for e, path in _resolve_effects(svc, project["id"], placements, project["theme"], 0.0)
    ]


def _saved_covers(svc: Services, project: dict) -> list:
    """Watermark covers saved on the video, or none while the administrator has them turned off."""
    if not watermark_covers_allowed(svc):
        return []
    return (loads(project.get("extras_json"), None) or {}).get("covers") or []


def _source_path(svc: Services, project: dict, number: int):
    """Local copy of video number `number` of a combined project."""
    sources = _source_list(project)
    if number >= len(sources):
        raise MediaError("A moment points at a video that is not in this project")
    child = _project(svc, sources[number]["id"])
    if not child.get("source_key"):
        raise MediaError("A video of this project is missing")
    return svc.storage.local_path(child["source_key"])


def _resolve_bumper(svc: Services, user_id: str, kind: str):
    """The intro or outro file for this user, or None when none is uploaded."""
    from .branding import bumper_key

    key = bumper_key(user_id, kind)
    if not svc.storage.exists(key):
        return None
    return svc.storage.local_path(key)


def _resolve_logo(svc: Services, user_id: str, saved: Optional[dict], project_id: Optional[str] = None,
                  clip_id: Optional[str] = None):
    """The logo for a clip, or None when it is off. The clip's own logo wins, then the video's
    logo, then the user's default logo from Setup."""
    from .branding import clean_logo, logo_key, project_logo_key
    from .media import Logo

    logo = clean_logo(saved)
    if not logo["enabled"]:
        return None
    candidates = []
    if project_id and clip_id:
        candidates.append(project_logo_key(project_id, clip_id))
    if project_id:
        candidates.append(project_logo_key(project_id))
    candidates.append(logo_key(user_id))
    key = next((k for k in candidates if svc.storage.exists(k)), None)
    if key is None:
        return None
    return Logo(path=svc.storage.local_path(key), opacity=logo["opacity"], size=logo["size"],
                x=logo["x"], y=logo["y"])


def _resolve_effects(svc: Services, project_id: str, placements: list[dict], theme: str, clip_length: float):
    """Yield (placement, local path) pairs for placements that point at a known effect."""
    from .effects import resolve_placements

    yield from resolve_placements(svc, theme, placements, clip_length)


def _update_project_progress(svc: Services, project_id: str) -> None:
    clips = svc.db.all("SELECT status FROM clips WHERE project_id = ?", (project_id,))
    total = len(clips)
    if total == 0:
        return
    finished = sum(1 for c in clips if c["status"] in ("done", "failed"))
    done = sum(1 for c in clips if c["status"] == "done")
    if finished < total:
        svc.set_project(project_id, progress=round(finished / total, 3),
                        status_message=f"Rendered {finished} of {total} clips")
        return
    asked = (svc.db.one("SELECT clip_count FROM projects WHERE id = ?", (project_id,)) or {}).get("clip_count") or total
    if done == total and total < asked:
        # Say why: the video was too short for the clips asked for, so the user knows what to change.
        message = (f"{done} clips are ready. You asked for {asked}, but only {total} fit in this video. "
                   "For more clips, ask for a shorter clip length or fewer moments per clip.")
    else:
        message = f"{done} of {total} clips are ready"
    if done < total:
        message += f". {total - done} failed and can be regenerated"
    svc.set_project(project_id, status="done", progress=1.0, status_message=message)


def handlers(svc: Services) -> dict:
    return {
        "download": lambda job: handle_download(svc, job),
        "transcribe": lambda job: handle_transcribe(svc, job),
        "plan": lambda job: handle_plan(svc, job),
        "render": lambda job: handle_render(svc, job),
    }
