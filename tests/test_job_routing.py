"""A server can be set to take only some job types (CLIPPER_WORKER_JOB_TYPES). YouTube downloads
stay on the server that holds the Google login; the others only transcribe, plan and render."""
import pytest

from clipper import services
from clipper.config import load_settings
from clipper.services import Services


def _svc(app_env, monkeypatch, types):
    monkeypatch.setenv("CLIPPER_HEAVY_JOBS", "2")
    monkeypatch.setenv("CLIPPER_LIGHT_JOBS", "3")
    if types is None:
        monkeypatch.delenv("CLIPPER_WORKER_JOB_TYPES", raising=False)
    else:
        monkeypatch.setenv("CLIPPER_WORKER_JOB_TYPES", types)
    monkeypatch.setattr(services, "memory_has_room", lambda: True)
    return Services.create(load_settings())


def test_empty_setting_takes_every_job_type(app_env, monkeypatch):
    svc = _svc(app_env, monkeypatch, None)
    assert svc.settings.worker_job_types == ()
    svc.queue.enqueue("local", None, "download")
    assert svc.queue.claim()["type"] == "download"


def test_a_worker_limited_to_render_and_transcribe_skips_downloads(app_env, monkeypatch):
    svc = _svc(app_env, monkeypatch, "transcribe, render,plan")
    assert svc.settings.worker_job_types == ("transcribe", "render", "plan")
    svc.queue.enqueue("local", None, "download")
    svc.queue.enqueue("local", None, "render", {"clip_id": "c1"})
    claimed = svc.queue.claim()
    assert claimed["type"] == "render"
    assert svc.queue.claim() is None  # the download stays queued for the server that has the login
    assert svc.db.one("SELECT COUNT(*) AS n FROM jobs WHERE status = 'queued' AND type = 'download'")["n"] == 1


def test_queued_downloads_do_not_hide_work_this_server_can_take(app_env, monkeypatch):
    svc = _svc(app_env, monkeypatch, "plan")
    for _ in range(120):  # more than the 100 jobs a worker looks at in one pass
        svc.queue.enqueue("local", None, "download")
    svc.queue.enqueue("local", None, "plan")
    claimed = svc.queue.claim()
    assert claimed is not None and claimed["type"] == "plan"
