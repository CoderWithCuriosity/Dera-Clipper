"""Live YouTube streams that have not finished are refused before any download starts, so they
cannot hold a worker slot forever (clipper/pipeline.py, download_platform_link)."""
import sys
import types

import pytest

from clipper.media import MediaError
from clipper.pipeline import download_platform_link


def _fake_yt_dlp(monkeypatch, info, downloads):
    module = types.ModuleType("yt_dlp")

    class DownloadError(Exception):
        pass

    class YoutubeDL:
        def __init__(self, options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def extract_info(self, url, download=False):
            return info

        def download(self, urls):
            downloads.append(urls)
            path = self.options["outtmpl"].replace("%(ext)s", "mp4")
            with open(path, "wb") as fh:
                fh.write(b"video")

    module.utils = types.SimpleNamespace(DownloadError=DownloadError)
    module.YoutubeDL = YoutubeDL
    monkeypatch.setitem(sys.modules, "yt_dlp", module)


@pytest.mark.parametrize("info", [{"is_live": True}, {"live_status": "is_live"}, {"live_status": "is_upcoming"}])
def test_a_live_stream_is_refused_before_downloading(monkeypatch, tmp_path, info):
    downloads = []
    _fake_yt_dlp(monkeypatch, info, downloads)
    with pytest.raises(MediaError, match="live stream"):
        download_platform_link("https://www.youtube.com/live/abc", tmp_path, str(tmp_path), 10**9)
    assert downloads == []


@pytest.mark.parametrize("info", [{"live_status": "post_live"}, {"is_live": False}, {}])
def test_a_finished_video_or_finished_stream_is_downloaded(monkeypatch, tmp_path, info):
    downloads = []
    _fake_yt_dlp(monkeypatch, info, downloads)
    found = download_platform_link("https://www.youtube.com/watch?v=abc", tmp_path, str(tmp_path), 10**9)
    assert found.suffix == ".mp4"
    assert len(downloads) == 1
