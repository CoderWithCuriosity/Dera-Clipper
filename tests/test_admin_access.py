"""Admin controls: sign-up switch, admin email, viewing a user's account, audit log."""
from fastapi.testclient import TestClient

import clipper.pipeline as pipeline
from clipper.api import create_app
from clipper.config import load_settings
from conftest import FakeEngine
from test_phase3 import auth_env  # noqa: F401  (shared fixture)

PASSWORD = "correct horse battery"


def _bearer(token):
    return {"Authorization": f"Bearer {token}"}


def _client(monkeypatch):
    monkeypatch.setattr(pipeline, "build_transcription_chain",
                        lambda svc, user_id, mode: [("local", FakeEngine(duration=40.0))])
    return create_app(load_settings())


def _sign_in_as_admin(c):
    token = c.post("/api/auth/register", json={"email": "owner@example.com", "password": PASSWORD}).json()
    return token["access_token"], token["user"]


def test_admin_turns_sign_up_off_and_on(auth_env, monkeypatch):
    with TestClient(_client(monkeypatch)) as c:
        admin_token, _ = _sign_in_as_admin(c)
        assert c.get("/api/auth/options").json()["registration_open"] is True

        off = c.put("/api/admin/registration", json={"open": False}, headers=_bearer(admin_token))
        assert off.status_code == 200 and off.json()["open"] is False
        assert c.get("/api/auth/options").json()["registration_open"] is False
        blocked = c.post("/api/auth/register", json={"email": "new@example.com", "password": PASSWORD})
        assert blocked.status_code == 403

        assert c.put("/api/admin/registration", json={"open": True}, headers=_bearer(admin_token)).status_code == 200
        allowed = c.post("/api/auth/register", json={"email": "new@example.com", "password": PASSWORD})
        assert allowed.status_code == 201


def test_only_admin_can_change_sign_up(auth_env, monkeypatch):
    with TestClient(_client(monkeypatch)) as c:
        admin_token, _ = _sign_in_as_admin(c)
        user = c.post("/api/auth/register", json={"email": "u@example.com", "password": PASSWORD}).json()
        assert c.put("/api/admin/registration", json={"open": False},
                     headers=_bearer(user["access_token"])).status_code == 403


def test_configured_admin_email_becomes_admin_at_sign_in(auth_env, monkeypatch):
    with TestClient(_client(monkeypatch)) as c:
        _sign_in_as_admin(c)
        c.post("/api/auth/register", json={"email": "chief@example.com", "password": PASSWORD})
    # Same database, now with the admin email configured.
    monkeypatch.setenv("CLIPPER_ADMIN_EMAIL", "chief@example.com")
    with TestClient(_client(monkeypatch)) as c:
        res = c.post("/api/auth/login", json={"email": "chief@example.com", "password": PASSWORD})
        assert res.status_code == 200
        assert res.json()["user"]["role"] == "admin"


def test_admin_views_a_user_and_the_view_is_limited(auth_env, monkeypatch):
    with TestClient(_client(monkeypatch)) as c:
        admin_token, admin_user = _sign_in_as_admin(c)
        staff = c.post("/api/auth/register", json={"email": "staff@example.com", "password": PASSWORD}).json()
        staff_id = staff["user"]["id"]

        view = c.post(f"/api/admin/users/{staff_id}/impersonate", headers=_bearer(admin_token))
        assert view.status_code == 200
        body = view.json()
        assert body["user"]["email"] == "staff@example.com"

        me = c.get("/api/auth/me", headers=_bearer(body["access_token"])).json()["user"]
        assert me["id"] == staff_id and me["role"] == "user"
        assert me["impersonated_by"] == admin_user["id"]

        # The viewed account cannot change its password, and cannot reach admin pages.
        blocked = c.post("/api/auth/change-password", headers=_bearer(body["access_token"]),
                         json={"current_password": PASSWORD, "new_password": "another long password"})
        assert blocked.status_code == 403
        assert c.get("/api/admin/users", headers=_bearer(body["access_token"])).status_code == 403

        events = c.get("/api/admin/audit", headers=_bearer(admin_token)).json()["events"]
        assert any(e["action"] == "impersonate" and e["target_email"] == "staff@example.com" for e in events)


def test_admin_cannot_view_another_admin_or_self_and_users_cannot_view(auth_env, monkeypatch):
    with TestClient(_client(monkeypatch)) as c:
        admin_token, admin_user = _sign_in_as_admin(c)
        assert c.post(f"/api/admin/users/{admin_user['id']}/impersonate",
                      headers=_bearer(admin_token)).status_code == 400
        user = c.post("/api/auth/register", json={"email": "plain@example.com", "password": PASSWORD}).json()
        assert c.post(f"/api/admin/users/{admin_user['id']}/impersonate",
                      headers=_bearer(user["access_token"])).status_code == 403
        assert c.get("/api/admin/audit", headers=_bearer(user["access_token"])).status_code == 403


def test_admin_turns_youtube_links_on_and_off(auth_env, monkeypatch):
    with TestClient(_client(monkeypatch)) as c:
        admin_token, _ = _sign_in_as_admin(c)
        assert c.get("/api/health").json()["platform_links"] is False
        user = c.post("/api/auth/register", json={"email": "viewer@example.com", "password": PASSWORD}).json()

        # Off: a YouTube link is refused with a clear message.
        refused = c.post("/api/projects", headers=_bearer(admin_token),
                         data={"url": "https://www.youtube.com/watch?v=abcdefghijk"})
        assert refused.status_code == 400 and "turned off" in refused.json()["detail"]

        assert c.put("/api/admin/platform-links", json={"open": True},
                     headers=_bearer(user["access_token"])).status_code == 403
        assert c.put("/api/admin/platform-links", json={"open": True},
                     headers=_bearer(admin_token)).json()["open"] is True
        assert c.get("/api/health").json()["platform_links"] is True
        accepted = c.post("/api/projects", headers=_bearer(admin_token),
                          data={"url": "https://www.youtube.com/watch?v=abcdefghijk"})
        assert "turned off" not in accepted.text

        c.put("/api/admin/platform-links", json={"open": False}, headers=_bearer(admin_token))
        assert c.get("/api/health").json()["platform_links"] is False


def test_watermark_covers_are_off_until_the_admin_turns_them_on(auth_env, monkeypatch, sample_video):
    with TestClient(_client(monkeypatch)) as c:
        admin_token, _ = _sign_in_as_admin(c)
        user = c.post("/api/auth/register", json={"email": "cover@example.com", "password": PASSWORD}).json()
        assert c.get("/api/health").json()["watermark_covers"] is False
        assert c.get("/api/admin/watermark-covers", headers=_bearer(admin_token)).json()["open"] is False
        assert c.put("/api/admin/watermark-covers", json={"open": True},
                     headers=_bearer(user["access_token"])).status_code == 403

        with open(sample_video, "rb") as fh:
            pid = c.post("/api/projects", headers=_bearer(user["access_token"]),
                         files={"file": ("s.mp4", fh, "video/mp4")}).json()["id"]
        body = {"areas": [{"x": 80, "y": 5, "w": 10, "h": 10}]}
        # Off: covers cannot be saved.
        assert c.put(f"/api/projects/{pid}/covers", json=body,
                     headers=_bearer(user["access_token"])).status_code == 403

        assert c.put("/api/admin/watermark-covers", json={"open": True},
                     headers=_bearer(admin_token)).json()["open"] is True
        assert c.get("/api/health").json()["watermark_covers"] is True
        assert c.put(f"/api/projects/{pid}/covers", json=body,
                     headers=_bearer(user["access_token"])).status_code != 403
        c.put("/api/admin/watermark-covers", json={"open": False}, headers=_bearer(admin_token))


def test_admin_resets_another_users_password_and_they_are_signed_out(auth_env, monkeypatch):
    NEW = "a brand new passphrase"
    with TestClient(_client(monkeypatch)) as c:
        admin_token, admin = _sign_in_as_admin(c)
        member = c.post("/api/auth/register", json={"email": "member@example.com", "password": PASSWORD}).json()
        member_id = member["user"]["id"]
        refresh = c.cookies.get("clipper_refresh")  # the member's sign-in on this device
        assert refresh

        too_short = c.patch(f"/api/admin/users/{member_id}", json={"password": "short"}, headers=_bearer(admin_token))
        assert too_short.status_code == 400

        own = c.patch(f"/api/admin/users/{admin['id']}", json={"password": NEW}, headers=_bearer(admin_token))
        assert own.status_code == 400  # the admin uses the Account page for their own password

        done = c.patch(f"/api/admin/users/{member_id}", json={"password": NEW}, headers=_bearer(admin_token))
        assert done.status_code == 200

        old_login = c.post("/api/auth/login", json={"email": "member@example.com", "password": PASSWORD})
        assert old_login.status_code == 401
        new_login = c.post("/api/auth/login", json={"email": "member@example.com", "password": NEW})
        assert new_login.status_code == 200

        # The member's earlier sign-in (its refresh token) no longer works after the reset.
        c.cookies.clear()
        c.cookies.set("clipper_refresh", refresh, path="/api/auth")
        stale = c.post("/api/auth/refresh")
        assert stale.status_code == 401
        audit = c.get("/api/admin/audit?limit=30", headers=_bearer(admin_token)).json()["events"]
        assert any(e["action"] == "reset_password" for e in audit)
        assert NEW not in str(audit)  # the password itself is never logged
