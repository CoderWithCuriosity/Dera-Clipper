"""Quick mode ("Let the AI do it") keeps the jump cut, sound hit and emphasis choices the user made."""
from conftest import wait_for


def test_quick_mode_saves_the_clip_option_choices(client, sample_video):
    with open(sample_video, "rb") as fh:
        pid = client.post("/api/projects", files={"file": ("s.mp4", fh, "video/mp4")},
                          data={"title": "Options in quick mode"}).json()["id"]
    wait_for(client, f"/api/projects/{pid}", lambda p: p["status"] == "awaiting_settings")
    res = client.post(f"/api/projects/{pid}/generate", json={
        "quick": True, "theme": "Highlights", "clip_length": 179, "clip_count": 20,
        "jump_cuts": False, "sound_hits": True, "emphasis": False,
    })
    assert res.status_code == 202, res.text
    extras = client.get(f"/api/projects/{pid}").json()["extras"]
    assert extras["jump_cuts"] is False
    assert extras["sound_hits"] is True
    assert extras["emphasis"] is False
