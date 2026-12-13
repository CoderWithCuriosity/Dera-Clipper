"""End-to-end check of a worker server: uploads a short test video to storage, transcribes it,
plans clips and renders them, checks the clip files exist, then deletes everything it made.

Run it as the clipper user, from /opt/clipper, with the same settings the service uses:
    sudo -u clipper bash -c "cd /opt/clipper && /opt/clipper/.venv/bin/python -I scripts/e2e_pipeline_check.py"
It writes to the database named in CLIPPER_DATABASE_URL, creates its own test user, project and jobs, and
deletes all of them at the end.
Prints 'cleaned up; result: done' when the pipeline works.
"""
import os, sys, time, subprocess
from pathlib import Path
sys.path.insert(0, "/opt/clipper")
for line in open("/etc/clipper/clipper.env"):
    line = line.strip()
    if line.startswith("CLIPPER_") and "=" in line:
        k, v = line.split("=", 1)
        os.environ[k] = v
os.environ["CLIPPER_RUN_WORKER"] = "false"
from clipper.config import load_settings
from clipper.services import Services, start_generation
from clipper.db import now_iso, new_id
settings = load_settings()
svc = Services.create(settings)
print("db:", svc.db.kind, "| worker types:", settings.worker_job_types, flush=True)
pid = new_id()
local = f"/tmp/e2e-{pid}.mp4"
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=20:size=640x360:rate=25",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=20", "-c:v", "libx264", "-c:a", "aac",
                "-shortest", local], check=True)
key = f"smoke-test/{pid}/source.mp4"
svc.storage.put_file(key, Path(local))
os.remove(local)
now = now_iso()
svc.db.run("DELETE FROM users WHERE id = 'e2e-user'")
svc.db.run("INSERT INTO users (id, email, role, disabled, created_at) VALUES ('e2e-user', 'e2e@example.com', 'user', 0, ?)", (now,))
svc.db.run("INSERT INTO projects (id, user_id, title, source_type, source_location, source_key, mode, status, progress, "
           "transcription_mode, duration, created_at, updated_at) VALUES (?, 'e2e-user', 'E2E full test', 'upload', 'test.mp4', ?, 'local', "
           "'transcribing', 0, 'local', 20.0, ?, ?)", (pid, key, now, now))
svc.queue.enqueue("e2e-user", pid, "transcribe")
print("transcribing...", flush=True)
deadline = time.time() + 1500
def wait(states):
    last = None
    while time.time() < deadline:
        p = svc.db.one("SELECT * FROM projects WHERE id = ?", (pid,))
        if p["status"] != last:
            print("status:", p["status"], "|", p.get("status_message"), flush=True)
            last = p["status"]
        if p["status"] in states:
            return p
        time.sleep(8)
    raise SystemExit("timed out")
p = wait(("awaiting_settings", "failed"))
if p["status"] == "failed":
    raise SystemExit("transcription failed: %s" % p.get("error"))
import json
words = []
phrases = ["what", "a", "goal", "amazing", "finish", "the", "crowd", "goes", "wild", "right", "now"]
t = 0.5
for i in range(40):
    w = phrases[i % len(phrases)]
    words.append({"start": round(t, 2), "end": round(t + 0.4, 2), "word": w})
    t += 0.5
segments = [{"start": 0.5, "end": 10.0, "text": "what a goal amazing finish the crowd goes wild"},
            {"start": 10.0, "end": 20.0, "text": "right now what a goal amazing finish the crowd goes wild"}]
svc.db.run("UPDATE transcripts SET segments_json = ?, words_json = ? WHERE project_id = ?",
           (json.dumps(segments), json.dumps(words), pid))
print("synthetic speech added for planning", flush=True)
print("generating clips (quick mode)...", flush=True)
start_generation(svc, svc.db.one("SELECT * FROM projects WHERE id = ?", (pid,)),
                 {"quick": True, "clip_length": 10, "clip_count": 2, "intro": False, "outro": False})
p = wait(("done", "failed"))
clips = svc.db.all("SELECT idx, status, start_sec, end_sec FROM clips WHERE project_id = ? ORDER BY idx", (pid,))
print("clips:", [(c["idx"], c["status"], round(c["start_sec"], 1), round(c["end_sec"], 1)) for c in clips], flush=True)
import boto3
s3 = boto3.client("s3", region_name=settings.s3_region)
objs = s3.list_objects_v2(Bucket=settings.s3_bucket, Prefix=f"{settings.s3_prefix}/clips/{pid}/").get("Contents", [])
print("clip files in S3:", [(o["Key"].split("/")[-1], o["Size"]) for o in objs], flush=True)
if p["status"] == "failed":
    print("project failed:", p.get("error"), flush=True)
# cleanup: everything this test created
for prefix in (f"{settings.s3_prefix}/smoke-test/{pid}/", f"{settings.s3_prefix}/clips/{pid}/", f"{settings.s3_prefix}/thumbs/{pid}/"):
    for o in s3.list_objects_v2(Bucket=settings.s3_bucket, Prefix=prefix).get("Contents", []):
        s3.delete_object(Bucket=settings.s3_bucket, Key=o["Key"])
svc.db.run("DELETE FROM clips WHERE project_id = ?", (pid,))
svc.db.run("DELETE FROM transcripts WHERE project_id = ?", (pid,))
svc.db.run("DELETE FROM jobs WHERE project_id = ?", (pid,))
svc.db.run("DELETE FROM projects WHERE id = ?", (pid,))
svc.db.run("DELETE FROM users WHERE id = 'e2e-user'")
print("cleaned up; result:", p["status"], flush=True)
