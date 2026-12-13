"""Refresh YouTube cookies from the persistent Chromium profile using Puppeteer.

The profile lives at settings.youtube_profile_dir and is logged in once, interactively.
This module launches Chromium (via Puppeteer, in a Node script) against a *copy* of that
profile, visits youtube.com, and writes a Netscape cookies.txt for yt-dlp. It never types
credentials.

Called from the download path when yt-dlp hits YouTube's bot check. If Puppeteer or the
profile is unavailable, it raises RefreshError and the caller falls back to the previous
behaviour (the original bot-check error is shown to the user).
"""
from __future__ import annotations

import logging
import os
import shutil
import subprocess
import time
from pathlib import Path
from typing import Optional

log = logging.getLogger("clipper.youtubecookies")

# Domains whose cookies yt-dlp needs for the "are you a bot" check.
YOUTUBE_DOMAINS = (".youtube.com", ".google.com", ".googlevideo.com", ".ytimg.com")

# Puppeteer lives here on the server; the Node script must run from this directory so that
# Node resolves the local `puppeteer` package instead of looking for a global install.
PUPPETEER_PROJECT_DIR = Path(os.environ.get("CLIPPER_PUPPETEER_DIR", "/opt/puppeteer-tools"))
PUPPETEER_SCRIPT = PUPPETEER_PROJECT_DIR / "refresh-youtube-cookies.mjs"


class RefreshError(RuntimeError):
    """The cookies could not be refreshed (Puppeteer missing, profile logged out, etc.)."""


def is_bot_check_error(message: str) -> bool:
    """True when yt-dlp's error is YouTube's bot check, i.e. a fresh cookie set would help.

    Other failures (404, private video, age gate, network) are not fixed by refreshing cookies,
    so we must not launch Chromium for them.
    """
    m = (message or "").lower()
    return (
        "sign in to confirm" in m
        or "not a bot" in m
        or ("http error 403" in m and "youtube" in m)
        or "confirm you're not a bot" in m
    )


def refresh(
    profile_dir: Path,
    out_file: Path,
    *,
    work_root: Optional[Path] = None,
    timeout_sec: int = 90,
) -> int:
    """Refresh the cookies file from the persistent profile.

    Copies the profile to a temp dir first, so the persistent profile is never locked by a
    crashed Chromium and two refreshes cannot fight over it. Returns the number of cookies
    written. Raises RefreshError on any failure.
    """
    profile_dir = Path(profile_dir)
    out_file = Path(out_file)
    if not profile_dir.is_dir():
        raise RefreshError(f"The YouTube profile directory does not exist: {profile_dir}")
    if not PUPPETEER_PROJECT_DIR.is_dir():
        raise RefreshError(f"The Puppeteer project directory does not exist: {PUPPETEER_PROJECT_DIR}")
    if not PUPPETEER_SCRIPT.is_file():
        raise RefreshError(f"The Puppeteer refresh script is missing: {PUPPETEER_SCRIPT}")
    node = shutil.which("node")
    if node is None:
        raise RefreshError("Node is not on PATH, so Puppeteer cannot run")

    out_file.parent.mkdir(parents=True, exist_ok=True)
    work_root = Path(work_root) if work_root else out_file.parent
    work_root.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    profile_copy = work_root / f"yt-profile-{stamp}"
    tmp_out = out_file.with_suffix(out_file.suffix + ".tmp")

    try:
        # A copy, so the real profile's lock file is untouched and two refreshes can run side by side.
        # Chromium leaves Singleton* lock symlinks that point at a dead process; skip them.
        shutil.copytree(profile_dir, profile_copy, symlinks=False,
                        ignore=shutil.ignore_patterns("Singleton*", "lockfile"))
    except OSError as exc:
        raise RefreshError(f"The YouTube profile could not be copied: {exc}") from exc

    try:
        cmd = [
            node, str(PUPPETEER_SCRIPT),
            "--profile", str(profile_copy),
            "--out", str(tmp_out),
        ]
        log.info("Refreshing YouTube cookies via Puppeteer (profile copy at %s)", profile_copy)
        try:
            result = subprocess.run(
                cmd,
                cwd=str(PUPPETEER_PROJECT_DIR),
                capture_output=True,
                text=True,
                timeout=timeout_sec,
            )
        except subprocess.TimeoutExpired as exc:
            raise RefreshError(f"The Puppeteer refresh timed out after {timeout_sec} s") from exc
        if result.returncode != 0:
            tail = (result.stderr or result.stdout or "").strip().splitlines()
            tail = " ".join(tail[-3:]) if tail else "no output"
            raise RefreshError(f"The Puppeteer refresh script failed: {tail[:400]}")
        if not tmp_out.is_file() or tmp_out.stat().st_size == 0:
            raise RefreshError("The Puppeteer refresh script wrote no cookies file")
        # Atomic swap: a running yt-dlp never sees a half-written file.
        os.replace(tmp_out, out_file)
        count = _count_cookies(out_file)
        log.info("Refreshed %d YouTube cookies into %s", count, out_file)
        return count
    finally:
        shutil.rmtree(profile_copy, ignore_errors=True)
        tmp_out.unlink(missing_ok=True)


def _count_cookies(path: Path) -> int:
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return 0
    return sum(1 for ln in lines if ln and not ln.startswith("#") and "\t" in ln)