"""The cookie refresh copies the Chromium profile first. A profile left by a stopped Chromium has
dangling Singleton* lock symlinks; the copy must skip them instead of failing."""
import os

import pytest

from clipper import youtubecookies


def test_profile_copy_skips_dangling_chromium_lock_links(tmp_path, monkeypatch):
    profile = tmp_path / "profile"
    (profile / "Default").mkdir(parents=True)
    (profile / "Default" / "Cookies").write_bytes(b"sqlite-ish")
    try:
        os.symlink("hostname-99999", profile / "SingletonLock")  # points at a dead process
    except OSError:
        pytest.skip("creating symlinks needs extra privileges on this system")
    puppeteer = tmp_path / "puppeteer"
    puppeteer.mkdir()
    script = puppeteer / "refresh-youtube-cookies.mjs"
    script.write_text("// test stub")
    monkeypatch.setattr(youtubecookies, "PUPPETEER_PROJECT_DIR", puppeteer)
    monkeypatch.setattr(youtubecookies, "PUPPETEER_SCRIPT", script)
    monkeypatch.setattr(youtubecookies.shutil, "which", lambda name: "/bin/sh" if name == "node" else None)

    # The copy must succeed; the stub script then fails, which is a RefreshError but not a copy error.
    with pytest.raises(youtubecookies.RefreshError) as info:
        youtubecookies.refresh(profile, tmp_path / "out" / "cookies.txt", work_root=tmp_path / "work")
    assert "could not be copied" not in str(info.value)
