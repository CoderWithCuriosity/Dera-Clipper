"""Combined projects: several videos, one set of clips. Planner rules run directly; the flow runs end to end."""
from conftest import wait_for
from clipper.planner import Moment, assemble_combined, clip_parts, clip_sources, trim_moment


def _m(start, end, score, source=0):
    return Moment(start=start, end=end, score=score, reason="r", source=source)


def test_merged_clip_takes_the_best_moment_of_each_video_first():
    pools = [[_m(0, 5, 0.9), _m(10, 15, 0.5)], [_m(20, 25, 0.8, 1)], [_m(30, 35, 0.7, 2)]]
    clips = assemble_combined(pools, [3, 1, 1])
    assert [m.source for m in clips[0]] == [0, 1, 2]
    assert clips[0][0].start == 0  # the best moment of video 0
    assert len(clips) == 2  # four moments: three in the merged clip, one left for a single clip
    used = [(m.source, m.start) for clip in clips for m in clip]
    assert len(set(used)) == len(used)  # no moment is used twice


def test_mixed_clips_rotate_through_the_videos():
    pools = [[_m(0, 5, 0.9), _m(6, 9, 0.4)], [_m(20, 25, 0.8, 1), _m(26, 30, 0.3, 1)]]
    clips = assemble_combined(pools, [2, 2])
    assert {m.source for m in clips[0]} == {0, 1}
    assert {m.source for m in clips[1]} == {0, 1}


def test_assembly_stops_when_moments_run_out():
    clips = assemble_combined([[_m(0, 5, 0.5)]], [2, 2])
    assert len(clips) == 1 and len(clips[0]) == 1


def test_trim_ends_on_a_segment_boundary_and_leaves_short_moments_alone():
    segs = [{"start": 0, "end": 4, "text": "a"}, {"start": 4, "end": 8, "text": "b"}, {"start": 8, "end": 12, "text": "c"}]
    assert trim_moment(_m(0, 12, 0.5), segs, 5) == (0, 8)
    assert trim_moment(_m(0, 3, 0.5), segs, 5) == (0, 3)


def test_clip_helpers_read_old_and_new_formats():
    assert clip_parts(0, 9, "[[1, 2], [3, 4]]") == [(1.0, 2.0), (3.0, 4.0)]
    assert clip_parts(0, 9, "[[1, 2, 1], [3, 4, 0]]") == [(1.0, 2.0), (3.0, 4.0)]
    assert clip_sources(0, "[[1, 2, 1], [3, 4, 0]]") == [1, 0]
    assert clip_sources(0, "[[1, 2], [3, 4]]") == [0, 0]
    assert clip_sources(0, None) == [0]


def _combined(client, sample_video, count=2):
    files = []
    handles = []
    for n in range(count):
        fh = open(sample_video, "rb")
        handles.append(fh)
        files.append(("files", (f"part{n}.mp4", fh, "video/mp4")))
    try:
        return client.post("/api/projects/combined", data={"title": "Two halves"}, files=files)
    finally:
        for fh in handles:
            fh.close()


def test_combined_project_makes_clips_from_both_videos(client, sample_video):
    res = _combined(client, sample_video, 2)
    assert res.status_code == 201, res.text
    pid = res.json()["id"]
    assert res.json()["source_type"] == "multi"

    project = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] in ("awaiting_settings", "failed"))
    assert project["status"] == "awaiting_settings", project
    assert [s["status"] for s in project["sources"]] == ["awaiting_settings", "awaiting_settings"]
    assert 79 < project["duration"] < 81
    assert [p["id"] for p in client.get("/api/projects").json()["projects"]] == [pid]  # videos stay hidden

    res = client.post(f"/api/projects/{pid}/generate", json={
        "theme": "Funny", "clip_length": 8, "clip_count": 2, "captions_style": "bold",
        "orientation": "landscape", "resolution": "720p",
    })
    assert res.status_code == 202, res.text
    done = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] in ("done", "failed"))
    assert done["status"] == "done", done
    clips = done["clips"]
    assert len(clips) == 2 and all(c["status"] == "done" for c in clips), clips
    assert sorted(clips[0]["sources"]) == [0, 1]  # the merged clip joins both videos
    assert clips[0]["moments"] == 2
    assert all(c["video_url"] for c in clips)
    assert 6 < clips[0]["length"] < 10


def test_combined_project_mixed_clips_from_five_or_more(client, sample_video):
    pid = _combined(client, sample_video, 2).json()["id"]
    wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] == "awaiting_settings")
    res = client.post(f"/api/projects/{pid}/generate", json={
        "theme": "Funny", "clip_length": 10, "clip_count": 5, "moments_per_clip": 2, "moments_min": 2,
        "captions_style": "off", "orientation": "landscape", "resolution": "720p",
    })
    assert res.status_code == 202, res.text
    done = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] in ("done", "failed"))
    assert done["status"] == "done", done
    clips = done["clips"]
    assert clips and all(c["status"] == "done" for c in clips)
    assert all(c["moments"] == 2 for c in clips)
    assert all(len(set(c["sources"])) == 2 for c in clips)  # each clip draws from both videos
    assert sorted(clips[0]["sources"]) == [0, 1]  # the first clip joins every video by default


def test_one_video_is_not_enough_for_a_combined_project(client, sample_video):
    res = _combined(client, sample_video, 1)
    assert res.status_code == 400


def test_a_video_that_fails_is_left_out_and_the_rest_go_on(client, sample_video, tmp_path, ffmpeg_bin):
    import subprocess

    silent = tmp_path / "silent.mp4"  # no audio track: the download step refuses it
    subprocess.run([ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi",
                    "-i", "testsrc=size=320x180:rate=25:duration=20", "-an", "-c:v", "libx264",
                    "-pix_fmt", "yuv420p", str(silent)], check=True)
    with open(sample_video, "rb") as good, open(silent, "rb") as bad:
        res = client.post("/api/projects/combined", data={"title": "Mixed"}, files=[
            ("files", ("good.mp4", good, "video/mp4")), ("files", ("silent.mp4", bad, "video/mp4"))])
    assert res.status_code == 201, res.text
    pid = res.json()["id"]
    project = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] in ("awaiting_settings", "failed"))
    assert project["status"] == "awaiting_settings", project
    assert [s["status"] for s in project["sources"]] == ["awaiting_settings", "failed"]
    assert "left out" in project["status_message"]
    assert 39 < project["duration"] < 41

    res = client.post(f"/api/projects/{pid}/generate", json={
        "theme": "Funny", "clip_length": 8, "clip_count": 1, "captions_style": "off",
        "orientation": "landscape", "resolution": "720p",
    })
    assert res.status_code == 202, res.text
    done = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] in ("done", "failed"))
    assert done["status"] == "done", done
    assert done["clips"][0]["sources"] == [0]


def test_every_clip_gets_the_moment_range_not_just_the_joined_one(client, sample_video):
    pid = _combined(client, sample_video, 2).json()["id"]
    wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] == "awaiting_settings")
    res = client.post(f"/api/projects/{pid}/generate", json={
        "theme": "Funny", "clip_length": 12, "clip_count": 3, "moments_per_clip": 3, "moments_min": 2,
        "captions_style": "off", "orientation": "landscape", "resolution": "720p",
    })
    assert res.status_code == 202, res.text
    done = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] in ("done", "failed"))
    assert done["status"] == "done", done
    clips = done["clips"]
    assert sorted(clips[0]["sources"]) == [0, 1]  # the joined clip still has every video
    assert len(clips) >= 2
    for clip in clips[1:]:
        assert 2 <= clip["moments"] <= 3, clip  # the rest follow the moments range
