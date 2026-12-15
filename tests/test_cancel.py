"""Cancelling a generation that was started by mistake, then generating again."""
import time

from conftest import wait_for

QUICK = {"quick": True, "theme": "Highlights", "clip_length": 20, "clip_count": 2}


def _ready_project(client, sample_video, title):
    with open(sample_video, "rb") as fh:
        pid = client.post("/api/projects", files={"file": ("s.mp4", fh, "video/mp4")},
                          data={"title": title}).json()["id"]
    wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] == "awaiting_settings")
    return pid


def test_cancel_is_refused_when_nothing_is_being_generated(client, sample_video):
    pid = _ready_project(client, sample_video, "Nothing to cancel")
    assert client.post(f"/api/projects/{pid}/cancel").status_code == 409


def test_cancel_a_mistaken_generate_then_generate_again(client, sample_video):
    pid = _ready_project(client, sample_video, "Mistaken generate")
    assert client.post(f"/api/projects/{pid}/generate", json=QUICK).status_code == 202

    res = client.post(f"/api/projects/{pid}/cancel")
    # The worker may already have finished. Then there is nothing to cancel, which is also fine.
    assert res.status_code in (200, 409), res.text
    if res.status_code == 200:
        # A plan that was already running may still be finishing. It must not save clips, start
        # renders, or leave the project on "planning". Wait for it to settle, then check again.
        settled = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] == "awaiting_settings", timeout=60)
        time.sleep(4)
        after = client.get(f"/api/projects/{pid}").json()
        assert after["status"] == "awaiting_settings", settled
        assert not after["clips"]

    assert client.post(f"/api/projects/{pid}/generate", json=QUICK).status_code == 202
    done = wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] == "done", timeout=240)
    assert done["clips"]
