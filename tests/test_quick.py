"""Quick mode: the AI finds every highlight and sets the settings. Event words win without a model."""
from conftest import wait_for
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
        "quick": True, "theme": "Highlights", "clip_length": 20, "clip_count": 20,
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
    assert done["extras"].get("quick") is True
