"""Libraries of sound effects and B-roll.

Every user has one personal library. The original library (id "platform") belongs to the
platform admin: the admin's own library is the original one. Nobody else can use a library
until its owner, or the platform admin, grants access. A user asks for access by choosing a
library or by typing another user's email. Only the owner (and the platform admin) can add
or remove effects, and only they (or the platform admin) can grant or refuse access."""
from __future__ import annotations

import hashlib
import logging
from pathlib import Path
from typing import Optional

from .db import dumps, loads, new_id, now_iso
from .media import MediaError

log = logging.getLogger("clipper.libraries")

PLATFORM = "platform"
KINDS = ("sound", "broll")
EXTENSIONS = {
    "sound": (".wav", ".mp3", ".ogg", ".m4a", ".aac", ".flac"),
    "broll": (".mp4", ".mov", ".webm", ".mkv"),
}
MAX_EFFECT_BYTES = 300 * 1024 * 1024


class LibraryError(ValueError):
    """A request the user can act on. The message is shown as is."""


class NotAllowed(PermissionError):
    pass


def ensure_platform(svc) -> None:
    """Create the original library once. It is owned by the platform admin."""
    if svc.db.one("SELECT id FROM libraries WHERE id = ?", (PLATFORM,)) is None:
        svc.db.run(
            "INSERT INTO libraries (id, owner_id, name, is_platform, created_at) VALUES (?, NULL, ?, 1, ?)",
            (PLATFORM, "Original library", now_iso()),
        )


def get(svc, library_id: str) -> dict:
    row = svc.db.one("SELECT * FROM libraries WHERE id = ?", (library_id or PLATFORM,))
    if row is None:
        raise LibraryError("That library does not exist")
    return row


def personal(svc, user: dict) -> dict:
    """The user's own library. For the platform admin, that is the original library."""
    if user["role"] == "admin":
        ensure_platform(svc)
        return get(svc, PLATFORM)
    row = svc.db.one("SELECT * FROM libraries WHERE owner_id = ? AND is_platform = 0", (user["id"],))
    if row is None:
        row = {"id": new_id(), "owner_id": user["id"], "name": "My library", "is_platform": 0}
        svc.db.run(
            "INSERT INTO libraries (id, owner_id, name, is_platform, created_at) VALUES (?, ?, ?, 0, ?)",
            (row["id"], user["id"], row["name"], now_iso()),
        )
    return row


def _grant(svc, library_id: str, user_id: str) -> Optional[dict]:
    return svc.db.one("SELECT * FROM library_access WHERE library_id = ? AND user_id = ?", (library_id, user_id))


def can_use(svc, user: dict, lib: dict) -> bool:
    if lib["owner_id"] == user["id"]:
        return True
    if lib["is_platform"]:
        return True  # the admin's original library is open to every account, no request needed
    grant = _grant(svc, lib["id"], user["id"])
    return bool(grant and grant["status"] == "granted")


def can_edit(user: dict, lib: dict) -> bool:
    return lib["owner_id"] == user["id"] or (bool(lib["is_platform"]) and user["role"] == "admin")


def can_decide(user: dict, lib: dict) -> bool:
    return lib["owner_id"] == user["id"] or user["role"] == "admin"


def _owner_email(svc, lib: dict) -> Optional[str]:
    if lib["owner_id"] is None:
        return None
    row = svc.db.one("SELECT email FROM users WHERE id = ?", (lib["owner_id"],))
    return row["email"] if row else None


def _owner_label(svc, lib: dict) -> str:
    return "Original library" if lib["is_platform"] else (_owner_email(svc, lib) or "a deleted user")


# -- access requests ----------------------------------------------------------------

def request_access(svc, user: dict, lib: dict) -> dict:
    if can_use(svc, user, lib):
        raise LibraryError("You already have access to this library")
    svc.db.run(
        "INSERT INTO library_access (library_id, user_id, status, requested_at, decided_at) "
        "VALUES (?, ?, 'requested', ?, NULL) "
        "ON CONFLICT (library_id, user_id) DO UPDATE SET status = 'requested', requested_at = excluded.requested_at",
        (lib["id"], user["id"], now_iso()),
    )
    return {"library_id": lib["id"], "status": "requested"}


def request_by_email(svc, user: dict, email: str) -> dict:
    email = (email or "").strip().lower()
    if not email:
        raise LibraryError("Enter the email of the user whose library you want")
    target = svc.db.one("SELECT * FROM users WHERE email = ?", (email,))
    if target is None or target["disabled"]:
        raise LibraryError("No user has that email")
    if target["id"] == user["id"]:
        raise LibraryError("That is your own library")
    return request_access(svc, user, personal(svc, target))


def decide(svc, actor: dict, lib: dict, user_id: str, grant: bool) -> None:
    """Grant or refuse a request, or remove a grant (refuse = remove)."""
    if not can_decide(actor, lib):
        raise NotAllowed("Only the library owner or the platform admin can decide this")
    if grant:
        svc.db.run(
            "INSERT INTO library_access (library_id, user_id, status, requested_at, decided_at) "
            "VALUES (?, ?, 'granted', ?, ?) "
            "ON CONFLICT (library_id, user_id) DO UPDATE SET status = 'granted', decided_at = excluded.decided_at",
            (lib["id"], user_id, now_iso(), now_iso()),
        )
    else:
        svc.db.run("DELETE FROM library_access WHERE library_id = ? AND user_id = ?", (lib["id"], user_id))


# -- what a user sees --------------------------------------------------------------

def overview(svc, user: dict) -> dict:
    ensure_platform(svc)
    own = personal(svc, user)
    usable: list[dict] = []
    seen: set[str] = set()

    def add(lib: dict, status: str) -> None:
        if lib["id"] in seen:
            return
        seen.add(lib["id"])
        usable.append({
            "id": lib["id"], "name": lib["name"], "is_platform": bool(lib["is_platform"]),
            "label": _owner_label(svc, lib), "mine": lib["owner_id"] == user["id"],
            "can_edit": can_edit(user, lib), "status": status,
        })

    add(own, "owner")
    add(get(svc, PLATFORM), "owner" if user["role"] == "admin" else "included")
    for row in svc.db.all("SELECT l.* FROM libraries l JOIN library_access a ON a.library_id = l.id "
                          "WHERE a.user_id = ? AND a.status = 'granted'", (user["id"],)):
        add(row, "granted")

    outgoing = []
    for row in svc.db.all("SELECT a.*, l.name, l.owner_id, l.is_platform FROM library_access a "
                          "JOIN libraries l ON l.id = a.library_id WHERE a.user_id = ? AND a.status = 'requested'",
                          (user["id"],)):
        outgoing.append({"library_id": row["library_id"], "library": _owner_label(svc, row),
                         "requested_at": row["requested_at"]})

    # Requests that wait for this user's decision: their own libraries, or all of them for the admin.
    incoming = []
    if user["role"] == "admin":
        rows = svc.db.all("SELECT a.*, l.name, l.owner_id, l.is_platform, u.email AS requester FROM library_access a "
                          "JOIN libraries l ON l.id = a.library_id JOIN users u ON u.id = a.user_id "
                          "WHERE a.status = 'requested' ORDER BY a.requested_at")
    else:
        rows = svc.db.all("SELECT a.*, l.name, l.owner_id, l.is_platform, u.email AS requester FROM library_access a "
                          "JOIN libraries l ON l.id = a.library_id JOIN users u ON u.id = a.user_id "
                          "WHERE a.status = 'requested' AND l.owner_id = ? ORDER BY a.requested_at", (user["id"],))
    for row in rows:
        incoming.append({"library_id": row["library_id"], "library": row["name"], "user_id": row["user_id"],
                         "email": row["requester"], "requested_at": row["requested_at"]})

    grants = []
    owned_ids = [u["id"] for u in usable if u["mine"]] + ([PLATFORM] if user["role"] == "admin" else [])
    for lib_id in owned_ids:
        for row in svc.db.all("SELECT a.user_id, u.email FROM library_access a JOIN users u ON u.id = a.user_id "
                              "WHERE a.library_id = ? AND a.status = 'granted'", (lib_id,)):
            grants.append({"library_id": lib_id, "user_id": row["user_id"], "email": row["email"]})

    return {"libraries": usable, "outgoing": outgoing, "incoming": incoming, "grants": grants}


# -- effects in a library -----------------------------------------------------------

def effects_in(svc, library_id: str) -> list[dict]:
    rows = svc.db.all("SELECT * FROM effects WHERE library_id = ? ORDER BY theme, kind, file_name", (library_id,))
    return [{"id": r["id"], "theme": r["theme"], "kind": r["kind"], "name": Path(r["file_name"]).stem,
             "duration": r["duration"]} for r in rows]


def themes(svc, lib: dict) -> list[str]:
    from .effects import DEFAULT_THEMES, list_themes

    if lib["is_platform"]:
        return list_themes(svc)
    names = {r["theme"] for r in svc.db.all("SELECT DISTINCT theme FROM effects WHERE library_id = ?", (lib["id"],))}
    return sorted(set(DEFAULT_THEMES) | names)


def clean_theme(name: str) -> str:
    name = " ".join((name or "").split())[:40]
    if not name:
        raise LibraryError("Give the theme a name, such as Funny or Gaming")
    return name


def add_effect(svc, lib: dict, user: dict, theme: str, kind: str, src: Path, original_name: str) -> dict:
    if not can_edit(user, lib):
        raise NotAllowed("Only the owner of this library can add effects to it")
    if kind not in KINDS:
        raise LibraryError("The kind must be sound or broll")
    theme = clean_theme(theme)
    ext = Path(original_name or "").suffix.lower()
    if ext not in EXTENSIONS[kind]:
        allowed = ", ".join(EXTENSIONS[kind])
        raise LibraryError(f"This file type is not allowed for {kind}. Use one of: {allowed}")
    if src.stat().st_size > MAX_EFFECT_BYTES:
        raise LibraryError("That file is too large for an effect")
    ff = svc.require_ffmpeg()
    try:
        info = ff.probe(src)
    except MediaError as exc:
        raise LibraryError("That file could not be read") from exc
    if kind == "sound" and not info["has_audio"]:
        raise LibraryError("A sound effect needs an audio track")
    if kind == "broll" and info["duration"] <= 0:
        raise LibraryError("That video could not be read")

    digest = hashlib.sha256(src.read_bytes()).hexdigest()
    effect_id = new_id()
    safe_name = "".join(ch for ch in Path(original_name).name if ch.isalnum() or ch in "-_.")[:80] or f"effect{ext}"
    key = f"libraries/{lib['id']}/{effect_id}{ext}"
    svc.storage.put_file(key, src)
    svc.db.run(
        "INSERT INTO effects (id, theme, kind, file_name, storage_key, duration, content_hash, transcript_json, "
        "tags_json, license, created_at, library_id) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)",
        (effect_id, theme, kind, safe_name, key, round(info["duration"], 2), digest, dumps([]),
         "Added by the library owner", now_iso(), lib["id"]),
    )
    return {"id": effect_id, "theme": theme, "kind": kind, "name": Path(safe_name).stem,
            "duration": round(info["duration"], 2)}


def remove_effect(svc, lib: dict, user: dict, effect_id: str) -> None:
    if not can_edit(user, lib):
        raise NotAllowed("Only the owner of this library can remove effects from it")
    row = svc.db.one("SELECT * FROM effects WHERE id = ? AND library_id = ?", (effect_id, lib["id"]))
    if row is None:
        raise LibraryError("That effect is not in this library")
    if row["storage_key"].startswith("libraries/"):
        svc.storage.delete(row["storage_key"])
    svc.db.run("DELETE FROM effects WHERE id = ?", (effect_id,))
