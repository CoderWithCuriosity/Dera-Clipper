"""Shared link cache: a link that was downloaded or transcribed before is reused by any project."""
from clipper import mediacache
from clipper.config import load_settings
from clipper.services import Services


def test_youtube_links_with_different_shapes_share_one_id():
    ids = {
        mediacache.media_id_for("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
        mediacache.media_id_for("https://youtu.be/dQw4w9WgXcQ"),
        mediacache.media_id_for("https://www.youtube.com/watch?feature=share&v=dQw4w9WgXcQ&t=12"),
        mediacache.media_id_for("https://www.youtube.com/shorts/dQw4w9WgXcQ"),
    }
    assert ids == {"yt-dQw4w9WgXcQ"}


def test_direct_links_are_keyed_by_exact_url():
    a = mediacache.media_id_for("https://example.com/a.mp4")
    b = mediacache.media_id_for("https://example.com/b.mp4")
    assert a.startswith("url-") and a != b
    assert a == mediacache.media_id_for("https://example.com/a.mp4")
    assert mediacache.media_id_for("") is None


def test_source_and_transcript_saved_by_one_project_are_found_by_another(app_env, monkeypatch):
    svc = Services.create(load_settings())
    mid = "yt-dQw4w9WgXcQ"
    assert mediacache.cached_source(svc.db, mid) is None
    mediacache.record_source(svc.db, mid, f"media/{mid}.mp4", 20.0, 1000)
    assert mediacache.cached_source(svc.db, mid)["source_key"] == f"media/{mid}.mp4"
    assert mediacache.cached_transcript(svc.db, mid) is None

    segs = [{"start": 0.0, "end": 1.0, "text": "hello"}]
    mediacache.record_transcript(svc.db, mid, f"media/{mid}.mp4", "local", "en", segs, None)
    got = mediacache.cached_transcript(svc.db, mid)
    assert got["engine"] == "local" and got["segments"] == segs

    # Saving the source again keeps the transcript.
    mediacache.record_source(svc.db, mid, f"media/{mid}.mp4", 21.0, 1200)
    assert mediacache.cached_transcript(svc.db, mid)["engine"] == "local"
