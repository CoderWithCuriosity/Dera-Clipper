"""Quick mode: the AI finds every highlight and sets the settings. Event words win without a model."""
from conftest import wait_for
from clipper.pipeline import common_title
from clipper.planner import heuristic_moments


def test_highlight_words_pull_a_window_up_without_a_model():
    segments = [{"start": float(t), "end": float(t) + 4.0, "text": "we keep talking about the weather today"}
                for t in range(0, 100, 4)]
    # A goal in the middle of the match, with little speech around it.
    segments[12] = {"start": 48.0, "end": 52.0, "text": "what a goal, unbelievable scores"}
    picks = heuristic_moments(segments, 20.0, 100.0, 3, highlights=True)
    assert picks, "some moments should be picked"
    assert any(p["start"] < 52.0 and p["end"] > 48.0 for p in picks[:1]), picks  # the top pick covers the goal


def test_quick_mode_makes_one_clip_per_highlight_in_time_order(client, sample_video):
    with open(sample_video, "rb") as fh:
        pid = client.post("/api/projects", files={"file": ("s.mp4", fh, "video/mp4")},
                          data={"title": "Match highlights"}).json()["id"]
    wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] == "awaiting_settings")
    res = client.post(f"/api/projects/{pid}/generate", json={
        "quick": True, "theme": "Highlights", "clip_length": 179, "clip_count": 20,
    })
    assert res.status_code == 202, res.text
    done = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] in ("done", "failed"))
    assert done["status"] == "done", done
    clips = done["clips"]
    assert clips and all(c["status"] == "done" for c in clips)
    assert done["clip_count"] == len(clips)  # the count now matches the highlights found
    starts = [c["start"] for c in clips]
    assert starts == sorted(starts)  # in the order they happen
    assert all(c["moments"] == 1 for c in clips)
    assert all(c["length"] <= 40.5 for c in clips)  # a 40-second video cannot give longer clips
    assert done["extras"].get("quick") is True


def test_common_title_is_what_the_videos_share():
    assert common_title(["13/12/2026 Premier League Highlight", "Premier League Goals week 3"]) == "Premier League"
    assert common_title(["Arsenal vs Chelsea highlight", "Arsenal goals show"]) == "Arsenal"
    assert common_title(["Alpha clip", "Beta clip"]) == ""  # nothing shared
    assert common_title(["Only one"]) == ""


def test_quick_clips_are_exactly_the_set_length_whatever_the_model_picked():
    from clipper.planner import normalise_moment

    starts = [float(i) for i in range(0, 600)]
    ends = [float(i) for i in range(1, 601)]
    short = normalise_moment({"start": 100.0, "end": 104.0}, 179.0, 600.0, starts, ends, exact=True)
    assert short["end"] - short["start"] == 179.0
    long = normalise_moment({"start": 100.0, "end": 400.0}, 179.0, 600.0, starts, ends, exact=True)
    assert long["end"] - long["start"] == 179.0
    near = normalise_moment({"start": 0.5, "end": 20.0}, 20.0, 20.0, [0.0, 0.5], [20.0], exact=True)
    assert near["start"] == 0.0 and near["end"] == 20.0
