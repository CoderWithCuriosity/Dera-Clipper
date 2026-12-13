"""Per-clip tools: framing without zoom, watermark covers, thumbnails, and per-clip logo and captions.
Real FFmpeg renders everything; transcription uses the fake engine from conftest."""
from clipper import media
from conftest import wait_for


def test_cover_boxes_convert_percent_to_pixels_and_skip_bad_areas():
    areas = [
        {"x": 10, "y": 10, "w": 20, "h": 10},          # normal
        {"x": 0, "y": 0, "w": 5, "h": 5},               # touches the corner: nudged in by one pixel
        {"x": 99, "y": 99, "w": 1, "h": 1},             # too small once nudged: dropped
        {"x": "bad", "y": 0, "w": 5, "h": 5},           # not a number: dropped
    ]
    boxes = media.cover_boxes(areas, 1000, 500)
    assert boxes[0] == (100, 50, 200, 50)
    assert boxes[1][0] == 1 and boxes[1][1] == 1 and all(v >= 4 for v in boxes[1][2:])
    assert len(boxes) == 2


def test_frame_chains_keep_the_whole_picture_and_smooth_covers_first():
    chains = media.fit_chains(1080, 1920, cover=[(10, 10, 50, 40)])
    joined = ";".join(chains)
    # Scaled to fit (not to fill, which is what caused the zoom), with a blurred copy behind.
    assert "force_original_aspect_ratio=decrease" in joined
    assert "boxblur" in joined
    assert "crop=1080:1920" not in joined.split("[bgb]")[1]  # the foreground is never cropped
    assert chains[0].startswith("delogo=x=10:y=10:w=50:h=40,split")


def test_probe_reports_frame_size(ffmpeg_bin, sample_video):
    info = media.Ffmpeg(ffmpeg_bin).probe(sample_video)
    assert (info["width"], info["height"]) == (640, 360)


def test_render_vertical_with_cover_and_mix(ffmpeg_bin, sample_video, tmp_path):
    ff = media.Ffmpeg(ffmpeg_bin)
    boxes = media.cover_boxes([{"x": 70, "y": 5, "w": 25, "h": 12}], 640, 360)
    single = ff.render_clip(sample_video, tmp_path / "v.mp4", 2.0, 10.0, work_dir=tmp_path / "w1",
                            orientation="vertical", resolution="720p", cover=boxes)
    assert (ff.probe(single)["width"], ff.probe(single)["height"]) == (720, 1280)
    mixed = ff.render_mix(sample_video, tmp_path / "m.mp4", [(1.0, 5.0), (12.0, 16.0)], work_dir=tmp_path / "w2",
                          orientation="square", resolution="720p", cover=boxes)
    assert (ff.probe(mixed)["width"], ff.probe(mixed)["height"]) == (720, 720)
    frame = ff.grab_frame(single, tmp_path / "f.jpg", 1.0, max_width=320)
    assert frame.stat().st_size > 500


def _upload(client, path, title="Clip tools"):
    with open(path, "rb") as fh:
        return client.post("/api/projects", files={"file": ("sample.mp4", fh, "video/mp4")},
                           data={"title": title})


def test_thumbnails_covers_frame_and_per_clip_edits(client, sample_video):
    pid = _upload(client, sample_video).json()["id"]
    wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] == "awaiting_settings")

    # Watermark covers are off until the administrator turns them on.
    assert client.put("/api/admin/watermark-covers", json={"open": True}).status_code == 200
    # The frame for drawing covers, then saving two covers on the project.
    frame = client.get(f"/api/projects/{pid}/frame?at=0.3")
    assert frame.status_code == 200 and frame.headers["content-type"] == "image/jpeg"
    saved = client.put(f"/api/projects/{pid}/covers", json={"areas": [
        {"x": 80, "y": 4, "w": 15, "h": 10}, {"x": 2, "y": 88, "w": 30, "h": 8}]})
    assert saved.status_code == 200, saved.text
    assert len(saved.json()["covers"]) == 2
    assert client.put(f"/api/projects/{pid}/covers", json={"areas": [
        {"x": 0, "y": 0, "w": 0, "h": 5}]}).status_code == 422

    # Generate one clip. It picks up the covers saved above.
    client.post(f"/api/projects/{pid}/generate", json={"theme": "Funny", "clip_length": 8, "clip_count": 1,
                                                       "orientation": "vertical", "resolution": "720p"})
    done = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] in ("done", "failed"))
    assert done["status"] == "done", done
    assert len(done["extras"]["covers"]) == 2
    clip = done["clips"][0]
    assert clip["thumb_url"] and clip["thumb_at"] is None

    # The thumbnail is made on first request and is a JPEG.
    thumb = client.get(clip["thumb_url"])
    assert thumb.status_code == 200 and thumb.headers["content-type"] == "image/jpeg"
    download = client.get(clip["thumb_url"] + "&download=1")
    assert "attachment" in download.headers.get("content-disposition", "")

    # Choosing a frame by time is remembered and asks for a new thumbnail.
    chosen = client.post(f"/api/clips/{clip['id']}/thumbnail", json={"at": 3.5})
    assert chosen.status_code == 200, chosen.text
    assert chosen.json()["at"] == 3.5
    assert client.post(f"/api/clips/{clip['id']}/thumbnail", json={"at": 999}).status_code == 400
    again = client.get(f"/api/projects/{pid}").json()["clips"][0]
    assert again["thumb_at"] == 3.5

    # Captions off and a logo that is not enabled: only this clip is re-made.
    res = client.post(f"/api/clips/{clip['id']}/regenerate", json={
        "captions_style": "off", "logo": {"enabled": False, "opacity": 60, "size": 20, "x": 3, "y": 3}})
    assert res.status_code == 202, res.text
    redone = wait_for(client, f"/api/projects/{pid}",
                      lambda p: p["status"] == "done" and p["clips"][0]["settings"].get("captions_style") == "off")
    settings = redone["clips"][0]["settings"]
    assert settings["logo"]["opacity"] == 60 and settings["logo"]["enabled"] is False

    # Turning a logo on before one is uploaded is refused with a clear message.
    refused = client.post(f"/api/clips/{clip['id']}/regenerate", json={
        "logo": {"enabled": True, "opacity": 80, "size": 15, "x": 97, "y": 3}})
    assert refused.status_code == 400
    assert "Upload a logo first" in refused.json()["detail"]

    # Deleting the project removes its thumbnails too.
    assert client.delete(f"/api/projects/{pid}").status_code == 200
    assert client.get(clip["thumb_url"]).status_code == 404


def test_thumbnail_options_pages_and_pick(client, sample_video):
    from clipper.api import _candidate_times

    first, second = _candidate_times(10.0, 0), _candidate_times(10.0, 1)
    assert len(first) == 6 and first != second
    assert all(0 < t < 10 for t in first + second)

    pid = _upload(client, sample_video, title="Thumb options").json()["id"]
    wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] == "awaiting_settings")
    client.post(f"/api/projects/{pid}/generate", json={"theme": "Funny", "clip_length": 8, "clip_count": 1,
                                                       "resolution": "720p"})
    clip = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] in ("done", "failed"))["clips"][0]

    page0 = client.post(f"/api/clips/{clip['id']}/thumbnail/options", json={"page": 0})
    assert page0.status_code == 200, page0.text
    options = page0.json()["options"]
    assert len(options) == 6
    image = client.get(options[2]["url"])
    assert image.status_code == 200 and image.headers["content-type"] == "image/jpeg"

    page1 = client.post(f"/api/clips/{clip['id']}/thumbnail/options", json={"page": 1}).json()["options"]
    assert [o["at"] for o in page1] != [o["at"] for o in options]

    picked = client.post(f"/api/clips/{clip['id']}/thumbnail", json={"at": options[2]["at"]})
    assert picked.status_code == 200
    assert client.get(f"/api/projects/{pid}").json()["clips"][0]["thumb_at"] == options[2]["at"]
