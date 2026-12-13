"""Libraries: every user has their own library of effects. Others see it only when granted.
The first account is the platform admin, and its library is the original library."""
import subprocess
from pathlib import Path

import pytest

from clipper.config import ROOT, load_settings

PASSWORD = "correct horse battery"


@pytest.fixture()
def auth_env(tmp_path, monkeypatch):
    monkeypatch.setenv("CLIPPER_MODE", "vps")
    monkeypatch.setenv("CLIPPER_REQUIRE_AUTH", "true")
    monkeypatch.setenv("CLIPPER_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("CLIPPER_EFFECTS_DIR", str(ROOT / "effects"))
    monkeypatch.setenv("CLIPPER_RUN_WORKER", "true")
    monkeypatch.setenv("CLIPPER_JOB_MAX_ATTEMPTS", "1")
    monkeypatch.setenv("CLIPPER_MASTER_KEY", "test-master-key-for-tests")
    monkeypatch.setenv("CLIPPER_COOKIE_SECURE", "false")
    monkeypatch.setenv("CLIPPER_BACKUP_EVERY_HOURS", "0")
    monkeypatch.delenv("CLIPPER_DATABASE_URL", raising=False)
    monkeypatch.delenv("CLIPPER_STORAGE", raising=False)
    monkeypatch.delenv("CLIPPER_USER_STORAGE_QUOTA_MB", raising=False)
    return tmp_path


@pytest.fixture()
def auth_client(auth_env):
    from fastapi.testclient import TestClient

    from clipper.api import create_app

    with TestClient(create_app(load_settings())) as c:
        yield c


def _token(client, email):
    res = client.post("/api/auth/register", json={"email": email, "password": PASSWORD})
    assert res.status_code == 201, res.text
    return res.json()["access_token"]


def _h(token):
    return {"Authorization": f"Bearer {token}"}


def _wav(ffmpeg_bin, path: Path) -> Path:
    subprocess.run([ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "sine=frequency=660:duration=1", str(path)], check=True)
    return path


def _my_library(client, token):
    libs = client.get("/api/libraries", headers=_h(token)).json()["libraries"]
    return next(lib for lib in libs if lib["mine"])["id"]


def test_no_storage_limit_by_default():
    settings = load_settings()
    assert settings.user_storage_quota_mb == 0
    assert settings.max_projects_per_user_per_day == 0


def test_each_user_has_own_library_and_access_is_granted(auth_client, ffmpeg_bin, tmp_path):
    admin = _token(auth_client, "boss@example.com")
    alice = _token(auth_client, "alice@example.com")
    bob = _token(auth_client, "bob@example.com")
    alice_lib = _my_library(auth_client, alice)
    assert alice_lib != _my_library(auth_client, bob) != "platform"

    # Alice adds a sound to her own library.
    wav = _wav(ffmpeg_bin, tmp_path / "boing.wav")
    with wav.open("rb") as fh:
        added = auth_client.post(f"/api/libraries/{alice_lib}/effects", headers=_h(alice),
                                 data={"theme": "Funny", "kind": "sound"},
                                 files={"file": ("boing.wav", fh, "audio/wav")})
    assert added.status_code == 201, added.text
    listing = auth_client.get(f"/api/libraries/{alice_lib}/effects", headers=_h(alice)).json()
    assert [e["theme"] for e in listing["effects"]] == ["Funny"] and listing["can_edit"] is True

    # Bob cannot see or add to it until granted, and asks by email.
    assert auth_client.get(f"/api/libraries/{alice_lib}/effects", headers=_h(bob)).status_code == 403
    assert auth_client.post("/api/libraries/request", headers=_h(bob),
                            json={"email": "alice@example.com"}).status_code == 201
    incoming = auth_client.get("/api/libraries", headers=_h(alice)).json()["incoming"]
    assert [r["email"] for r in incoming] == ["bob@example.com"]

    # Alice grants access: Bob can use the library but not change it.
    bob_id = incoming[0]["user_id"]
    assert auth_client.put(f"/api/libraries/{alice_lib}/access/{bob_id}", headers=_h(alice),
                           json={"grant": True}).status_code == 200
    assert auth_client.get(f"/api/libraries/{alice_lib}/effects", headers=_h(bob)).status_code == 200
    assert auth_client.get(f"/api/themes?library={alice_lib}", headers=_h(bob)).status_code == 200
    with wav.open("rb") as fh:
        blocked = auth_client.post(f"/api/libraries/{alice_lib}/effects", headers=_h(bob),
                                   data={"theme": "Funny", "kind": "sound"},
                                   files={"file": ("boing.wav", fh, "audio/wav")})
    assert blocked.status_code == 403

    # Alice removes the grant. Bob is shut out again.
    assert auth_client.put(f"/api/libraries/{alice_lib}/access/{bob_id}", headers=_h(alice),
                           json={"grant": False}).status_code == 200
    assert auth_client.get(f"/api/libraries/{alice_lib}/effects", headers=_h(bob)).status_code == 403

    # A stranger cannot decide Alice's requests.
    carol = _token(auth_client, "carol@example.com")
    assert auth_client.put(f"/api/libraries/{alice_lib}/access/{bob_id}", headers=_h(carol),
                           json={"grant": True}).status_code == 403


def test_admin_original_library_and_admin_grants_on_any_library(auth_client, ffmpeg_bin, tmp_path):
    admin = _token(auth_client, "boss@example.com")
    dana = _token(auth_client, "dana@example.com")
    dana_lib = _my_library(auth_client, dana)

    # The original library is the admin's own; the placeholder effects are in it.
    original = auth_client.get("/api/libraries/platform/effects", headers=_h(admin)).json()
    assert original["can_edit"] is True and original["effects"]

    # Dana cannot use the original library until the admin grants it.
    assert auth_client.get("/api/libraries/platform/effects", headers=_h(dana)).status_code == 403
    assert auth_client.post("/api/libraries/request", headers=_h(dana), json={"library_id": "platform"}).status_code == 201
    dana_id = auth_client.get("/api/libraries", headers=_h(admin)).json()["incoming"][0]["user_id"]
    assert auth_client.put("/api/libraries/platform/access/" + dana_id, headers=_h(admin),
                           json={"grant": True}).status_code == 200
    themes = auth_client.get("/api/themes?library=platform", headers=_h(dana)).json()["themes"]
    assert "Funny" in themes

    # The admin can also grant access to someone else's library.
    assert auth_client.put(f"/api/libraries/{dana_lib}/access/{dana_id}", headers=_h(admin),
                           json={"grant": True}).status_code == 200


def test_request_by_email_rules(auth_client):
    admin = _token(auth_client, "boss@example.com")
    eve = _token(auth_client, "eve@example.com")
    assert auth_client.post("/api/libraries/request", headers=_h(eve),
                            json={"email": "nobody@example.com"}).status_code == 400
    assert auth_client.post("/api/libraries/request", headers=_h(eve),
                            json={"email": "eve@example.com"}).status_code == 400
    assert auth_client.post("/api/libraries/request", headers=_h(eve),
                            json={"library_id": "does-not-exist"}).status_code == 400


def test_youtube_cookies_uploaded_by_any_user_and_shared(auth_client):
    _token(auth_client, "owner@example.com")
    frank = _token(auth_client, "frank@example.com")
    cookies = ("# Netscape HTTP Cookie File\n"
               ".youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tabc\n").encode()
    res = auth_client.post("/api/admin/youtube-cookies", headers=_h(frank),
                           files={"file": ("cookies.txt", cookies, "text/plain")})
    assert res.status_code == 201, res.text
    assert auth_client.get("/api/admin/youtube-cookies", headers=_h(frank)).json()["saved_at"]
