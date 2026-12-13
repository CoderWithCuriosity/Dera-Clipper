"""A user with no AI provider uses the administrator's; a user with their own keeps only their own."""
from fastapi.testclient import TestClient

import clipper.pipeline as pipeline
from clipper.api import create_app
from clipper.config import load_settings
from clipper.db import new_id, now_iso
from clipper.services import Services
from conftest import FakeEngine
from test_phase3 import auth_env  # noqa: F401  (shared fixture)

PASSWORD = "correct horse battery"


def _bearer(token):
    return {"Authorization": f"Bearer {token}"}


def _add_provider(svc, user_id, kind, name):
    svc.db.run(
        "INSERT INTO providers (id, user_id, kind, preset, name, base_url, model, api_key_enc, api_key_hint, "
        "priority, enabled, created_at) VALUES (?, ?, ?, 'groq', ?, NULL, 'llama', 'x', '1234', 100, 1, ?)",
        (new_id(), user_id, kind, name, now_iso()),
    )


def test_user_without_provider_uses_admin_and_own_provider_wins(auth_env, monkeypatch):
    monkeypatch.setattr(pipeline, "build_transcription_chain",
                        lambda svc, user_id, mode: [("local", FakeEngine(duration=40.0))])
    with TestClient(create_app(load_settings())) as c:
        admin = c.post("/api/auth/register", json={"email": "admin@example.com", "password": PASSWORD}).json()
        user = c.post("/api/auth/register", json={"email": "newbie@example.com", "password": PASSWORD}).json()
        admin_id, user_id = admin["user"]["id"], user["user"]["id"]

        svc = Services.create(load_settings())
        _add_provider(svc, admin_id, "llm", "Admin Groq")
        assert svc.provider_owner(user_id, "llm") == admin_id

        listing = c.get("/api/providers", headers=_bearer(user["access_token"])).json()
        assert listing["providers"] == []
        groups = {g["kind"]: g["providers"] for g in listing["inherited"]}
        assert groups["llm"][0]["name"] == "Admin Groq"
        assert "api_key" not in str(listing)

        # Once the user adds their own key, only their own providers are used.
        _add_provider(svc, user_id, "llm", "My Gemini")
        assert svc.provider_owner(user_id, "llm") == user_id
        again = c.get("/api/providers", headers=_bearer(user["access_token"])).json()
        assert [g["kind"] for g in again["inherited"]] == []
