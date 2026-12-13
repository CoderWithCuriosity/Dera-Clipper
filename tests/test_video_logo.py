"""A logo for one video or one clip, chosen above the default logo; re-making clips without planning them."""
import subprocess

import pytest
from fastapi.testclient import TestClient

import clipper.pipeline as pipeline
from clipper.api import create_app
from clipper.branding import logo_key, project_logo_key
from clipper.config import load_settings
from clipper.db import new_id, now_iso
from clipper.services import Services
from conftest import FakeEngine
from test_phase3 import auth_env  # noqa: F401  (shared fixture)

PASSWORD = "correct horse battery"


def _bearer(token):
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def png(tmp_path, ffmpeg_bin):
    path = tmp_path / "logo.png"
    subprocess.run([ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi",
                    "-i", "color=c=red:size=64x64", "-frames:v", "1", str(path)], check=True)
    return path


def _client(monkeypatch):
    monkeypatch.setattr(pipeline, "build_transcription_chain",
                        lambda svc, user_id, mode: [("local", FakeEngine(duration=40.0))])
    return create_app(load_settings())


def test_video_logo_upload_preview_and_removal(auth_env, monkeypatch, sample_video, png):
    with TestClient(_client(monkeypatch)) as c:
        token = c.post("/api/auth/register", json={"email": "logo@example.com", "password": PASSWORD}).json()["access_token"]
        with open(sample_video, "rb") as fh:
            project = c.post("/api/projects", headers=_bearer(token),
                             files={"file": ("s.mp4", fh, "video/mp4")}).json()
        pid = project["id"]
        with open(png, "rb") as fh:
            up = c.post(f"/api/projects/{pid}/logo", headers=_bearer(token), files={"file": ("mine.png", fh, "image/png")})
        assert up.status_code == 201 and up.json()["logo_file"]["name"] == "mine.png"
        assert c.get(f"/api/projects/{pid}", headers=_bearer(token)).json()["extras"]["logo_file"]["name"] == "mine.png"
        assert c.get(f"/api/projects/{pid}/logo/image", headers=_bearer(token)).status_code == 200

        other = c.post("/api/auth/register", json={"email": "other@example.com", "password": PASSWORD}).json()
        assert c.get(f"/api/projects/{pid}/logo/image", headers=_bearer(other["access_token"])).status_code == 404

        assert c.delete(f"/api/projects/{pid}/logo", headers=_bearer(token)).status_code == 200
        assert c.get(f"/api/projects/{pid}/logo/image", headers=_bearer(token)).status_code == 404
        assert "logo_file" not in c.get(f"/api/projects/{pid}", headers=_bearer(token)).json()["extras"]

        # No clips exist yet (the project is still working, or has none): the re-make is refused.
        assert c.post(f"/api/projects/{pid}/rerender", headers=_bearer(token)).status_code in (400, 409)


def test_clip_logo_beats_video_logo_beats_default(auth_env, monkeypatch, png):
    svc = Services.create(load_settings())
    user_id, project_id, clip_id = new_id(), new_id(), new_id()
    now = now_iso()
    svc.db.run("INSERT INTO users (id, email, password_hash, role, disabled, created_at) VALUES (?, ?, 'x', 'user', 0, ?)",
               (user_id, "precedence@example.com", now))
    svc.db.run("INSERT INTO projects (id, user_id, title, source_type, source_location, mode, status, created_at, updated_at) "
               "VALUES (?, ?, 'p', 'upload', 'p.mp4', 'local', 'done', ?, ?)", (project_id, user_id, now, now))
    saved = {"enabled": True}

    def chosen(cid=None):
        logo = pipeline._resolve_logo(svc, user_id, saved, project_id=project_id, clip_id=cid)
        return None if logo is None else logo.path.name

    assert chosen(clip_id) is None  # no logo anywhere

    svc.storage.put_file(logo_key(user_id), png)
    assert chosen(clip_id) == "logo.png"  # default from Setup

    svc.storage.put_file(project_logo_key(project_id), png)
    video_path = pipeline._resolve_logo(svc, user_id, saved, project_id=project_id, clip_id=clip_id).path
    assert str(video_path).replace("\\", "/").endswith(f"projects/{project_id}/logo.png")

    svc.storage.put_file(project_logo_key(project_id, clip_id), png)
    chosen_path = pipeline._resolve_logo(svc, user_id, saved, project_id=project_id, clip_id=clip_id).path
    assert str(chosen_path).replace("\\", "/").endswith(f"clip-{clip_id}.png")

    assert pipeline._resolve_logo(svc, user_id, {"enabled": False}, project_id=project_id, clip_id=clip_id) is None
