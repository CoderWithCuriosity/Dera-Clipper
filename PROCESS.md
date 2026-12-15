# AI Clipper: full setup guide (AWS, from an empty account)

This guide starts from a new AWS account and ends with a working website that makes clips from long videos. It also covers YouTube links, the one-time Google sign-in on the server, backups, and what to do when something breaks.

Nothing in this file is a real secret. Replace every value written in `UPPER-CASE` or `<angle brackets>` with your own. Never paste passwords, keys, cookies, or the master key into chat, git, or any file in the project.

---

## 0. What you are building

| Part | What it does | Where it runs |
|---|---|---|
| Website and API | Sign-in, projects, settings, downloads | Service `clipper` on the server, port 80 |
| Job worker | Transcribes and renders clips | Service `clipper-worker` on the server |
| Storage | Uploaded videos and clips | S3 bucket in your AWS account |
| Server | Runs the two services | One EC2 instance (Ubuntu) |
| Optional: YouTube links | Downloads a YouTube video when you paste a link | yt-dlp on the server, with cookies from a Google login |

Costs: an EC2 `c7i-flex.large` instance (or similar), an 8 GB root disk, a 20 GB data disk, an Elastic IP, and S3 usage. **Stop the instance when you are not using it.** A stopped instance does not bill for compute.

---

## 1. AWS account setup (once)

1. **Create the account** at aws.amazon.com and sign in to the console as the root user.
2. **Turn on billing alerts.** Billing → Billing preferences → enable "Receive Billing Alerts". Then Billing → Budgets → create a monthly budget (for example 20 USD) with an email alert. This is your safety net.
3. **Turn on MFA** on the root user (Security credentials → MFA).
4. **Create an admin user for daily work** (IAM → Users → Create user). Give it the `AdministratorAccess` policy or only what you need: EC2, S3, IAM roles. Sign in with that user from now on. Keep the root user for billing only.
5. **Pick a region** that your account can use. Some accounts are limited to a few regions by an organization policy. Use the same region for everything below. (The live setup used `eu-north-1`; yours may be different.)
6. **Create a key pair** for SSH (EC2 → Key pairs → Create key pair, type RSA or ED25519, format `.pem`). The file downloads once. Move it to `C:\Users\YOU\.ssh\clipper.pem` on Windows. Never commit it or send it to anyone.

### 1.1 S3 bucket

1. S3 → Create bucket. Name: `clipper-<your-account-id>-<region>` (must be globally unique). Region: the same as the server.
2. Keep **Block all public access** turned on. Clips are shared with signed links, not public links.
3. Leave the rest at defaults.

### 1.2 IAM role for the server

The server reads and writes the bucket through an IAM role, so no access keys are stored on it.

1. IAM → Policies → Create policy (JSON). Paste this and replace the bucket name:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::YOUR-BUCKET/*"
    },
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:GetBucketLocation"],
      "Resource": "arn:aws:s3:::YOUR-BUCKET"
    }
  ]
}
```

2. Name the policy `clipper-bucket-access`.
3. IAM → Roles → Create role → AWS service → EC2. Attach `clipper-bucket-access`. Name the role `clipper-server-role`.

### 1.3 Security group (firewall)

EC2 → Security Groups → Create security group `clipper-sg` in the same VPC as the instance.

| Type | Port | Source | Why |
|---|---|---|---|
| SSH | 22 | **My IP** only | Your admin access. Use your current public IP (shown by the console). |
| HTTP | 80 | 0.0.0.0/0 | The website |
| HTTPS | 443 | 0.0.0.0/0 | Only if you later add a domain and HTTPS (section 9) |

Do **not** open port 5900 or any other port. Remote screen access (section 8) goes through an SSH tunnel and needs no open port.

### 1.4 Launch the instance

1. EC2 → Launch instance.
2. Name: `clipper`.
3. AMI: **Ubuntu Server 26.04 LTS** (64-bit x86).
4. Instance type: **c7i-flex.large** (2 vCPU, 4 GB RAM). Smaller types run out of memory with long videos. Some accounts only allow free-tier types.
5. Key pair: the one from step 6 above.
6. Network: your VPC, a public subnet, **Auto-assign public IP: enable**, security group `clipper-sg`.
7. Storage: root volume **30 GB gp3** (the live server ran with 8 GB and ran out of space; 30 GB avoids that). Add a second volume of 20 GB gp3 for data if you want it on its own disk. The guide below uses the root disk for everything, so the second volume is optional.
8. Advanced details → IAM instance profile: `clipper-server-role`.
9. Launch.

### 1.5 Elastic IP (a fixed address)

EC2 → Elastic IPs → Allocate → Associate with the `clipper` instance. Write down the address as `YOUR-SERVER-IP`. Without this the address changes every time the instance stops.

---

## 2. Connect to the server (Windows)

Open **Command Prompt** or **PowerShell** on your laptop:

```
ssh -i C:\Users\YOU\.ssh\clipper.pem ubuntu@YOUR-SERVER-IP
```

The first time, answer `yes` to the fingerprint question. You are now on the server as user `ubuntu`. Type `exit` to leave.

If you see **"Identity file ... not accessible"**, the path is wrong or has a typo. Use the full path. If you see **"Permission denied (publickey)"**, you used the wrong key file or the wrong user (Ubuntu images use `ubuntu`).

On Windows, the key file can be locked by permissions. If ssh complains about "permissions are too open", run in PowerShell:

```
icacls "C:\Users\YOU\.ssh\clipper.pem" /inheritance:r /grant:r "%USERNAME%:R"
```

Every command in sections 3 onward runs **on the server**, inside the `ssh` session, unless it says otherwise.

---

## 3. Install the system packages

```
sudo apt-get update
sudo apt-get install -y python3-venv python3-pip ffmpeg unzip curl git ca-certificates
node -v
```

If `node -v` does not show version 22 or newer, install Node.js 22:

```
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v
```

---

## 4. Create the service user and folders

```
sudo useradd --system --home /opt/clipper --shell /usr/sbin/nologin clipper
sudo mkdir -p /etc/clipper /var/lib/clipper
sudo chown -R clipper:clipper /var/lib/clipper
sudo chmod 700 /var/lib/clipper
```

---

## 5. Put the code on the server

Your code lives in git. Use **your own repository URL**, not someone else's.

```
sudo git clone https://github.com/YOUR-GITHUB-USER/YOUR-REPO.git /opt/clipper
sudo chown -R root:root /opt/clipper
```

If the repo is private, create a GitHub personal access token (read-only, repository contents) and use `https://YOUR-GITHUB-USER:TOKEN@github.com/...` once. Do not save the token in any file in the project.

Create the Python environment and install the packages:

```
sudo python3 -m venv /opt/clipper/.venv
sudo /opt/clipper/.venv/bin/pip install -r /opt/clipper/requirements.txt
sudo /opt/clipper/.venv/bin/pip install faster-whisper "av>=11,<17" boto3 "psycopg[binary]" yt-dlp yt-dlp-ejs deno
```

Keep `av` below 17. Version 17 and up breaks faster-whisper with a `metadata_errors` error.

---

## 6. The settings file

Create `/etc/clipper/clipper.env` with this content. Replace the `UPPER-CASE` parts:

```
CLIPPER_MODE=vps
CLIPPER_HOST=0.0.0.0
CLIPPER_PORT=80
CLIPPER_DATA_DIR=/var/lib/clipper

# Generated below, never shared. Losing it means saved API keys cannot be read.
CLIPPER_MASTER_KEY=PASTE-GENERATED-KEY-HERE

# Database. SQLite is the default and was used until the switch in section 16.6.
# After the switch, every server uses the PostgreSQL database instead:
# CLIPPER_DATABASE_URL=postgresql://clipper_app:PASSWORD@127.0.0.1:5432/clipper

# The first account that signs up with this email becomes the administrator.
CLIPPER_ADMIN_EMAIL=YOUR-ADMIN-EMAIL
# Keep this true until the administrator account exists; then set it to false.
CLIPPER_ALLOW_REGISTRATION=true
# No HTTPS yet, so cookies cannot require it.
CLIPPER_COOKIE_SECURE=false

# Transcription on this server (4 GB RAM is the minimum for the 'base' model)
CLIPPER_TRANSCRIPTION_ENGINE=local
CLIPPER_WHISPER_MODEL=base

# Storage: the S3 bucket from section 1.1
CLIPPER_STORAGE=s3
CLIPPER_S3_BUCKET=YOUR-BUCKET
CLIPPER_S3_REGION=YOUR-REGION

# Two services: the website and the worker
CLIPPER_RUN_WORKER=false
CLIPPER_HEAVY_JOBS=1
CLIPPER_LIGHT_JOBS=3

# YouTube links (the administrator can also switch this on the Admin page)
CLIPPER_ALLOW_PLATFORM_LINKS=true

# Browser used by the YouTube cookie refresh (section 9)
PUPPETEER_CACHE_DIR=/opt/puppeteer-tools/cache
```

Generate the master key on the server and paste it into the file:

```
python3 -c "import secrets; print(secrets.token_urlsafe(48))"
```

Then lock the file:

```
sudo chown root:clipper /etc/clipper/clipper.env
sudo chmod 640 /etc/clipper/clipper.env
```

**Save a copy of the master key somewhere safe and separate** (a password manager). Backups never include it.

---

## 7. Start the services

Copy the unit files from the repo and add the PATH drop-ins (they let the services find `deno`, `yt-dlp`, and Node):

```
sudo cp /opt/clipper/deploy/clipper.service /etc/systemd/system/clipper.service
sudo cp /opt/clipper/deploy/clipper-worker.service /etc/systemd/system/clipper-worker.service
for s in clipper clipper-worker; do
  sudo mkdir -p /etc/systemd/system/$s.service.d
  printf '[Service]\nEnvironment=PATH=/opt/clipper/.venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n' | sudo tee /etc/systemd/system/$s.service.d/path.conf >/dev/null
done
```

The settings file already sets `CLIPPER_PORT=80`. The app then needs permission to bind to port 80 as a non-root user, so add that capability to the website unit:

```
sudo sed -i 's/^UMask=0077$/UMask=0077\nAmbientCapabilities=CAP_NET_BIND_SERVICE/' /etc/systemd/system/clipper.service
sudo systemctl daemon-reload
sudo systemctl enable --now clipper clipper-worker
sudo systemctl status clipper clipper-worker --no-pager
```

Both should say `active (running)`. Check the website from the server:

```
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1/api/health
```

It should print `200`. From your laptop, open `http://YOUR-SERVER-IP` in a browser.

### 7.1 Check the setup

```
sudo -u clipper bash -c "set -a; . /etc/clipper/clipper.env; set +a; cd /opt/clipper && /opt/clipper/.venv/bin/python -m clipper preflight"
```

Every line should say `[OK ]`. A `[WARN] Memory` line on a 4 GB machine is expected.

---

## 8. First sign-in and locking the site

1. Open `http://YOUR-SERVER-IP` and create an account with **the same email as `CLIPPER_ADMIN_EMAIL`**. That account becomes the administrator.
2. Sign in, open **Admin**, and check the switches.
3. When the administrator account exists, close sign-ups: set `CLIPPER_ALLOW_REGISTRATION=false` in `/etc/clipper/clipper.env` (or use the sign-up switch on the Admin page), then `sudo systemctl restart clipper`.
4. Set up a language model provider on **Setup** (Groq, Gemini, or Ollama). Without one, clip choice falls back to a simple speech-density method.

---

## 9. YouTube links (optional)

Direct video file links always work. YouTube links need a login, because YouTube blocks servers without one ("Sign in to confirm you're not a bot"). The steps below set that up. The login is a password: treat the profile folder and any cookie file as secrets.

### 9.1 Install Puppeteer and Chrome for the refresh

```
sudo mkdir -p /opt/puppeteer-tools
sudo chown ubuntu:ubuntu /opt/puppeteer-tools
cd /opt/puppeteer-tools
printf '{\n  "name": "puppeteer-tools",\n  "version": "1.0.0",\n  "private": true,\n  "dependencies": { "puppeteer": "^26.1.0" }\n}\n' > package.json
PUPPETEER_CACHE_DIR=/opt/puppeteer-tools/cache npm install
PUPPETEER_CACHE_DIR=/opt/puppeteer-tools/cache npx puppeteer browsers install chrome
PUPPETEER_CACHE_DIR=/opt/puppeteer-tools/cache npx puppeteer browsers install chrome-headless-shell
sudo chmod -R o+rX /opt/puppeteer-tools
```

Copy the refresh script from the repo:

```
sudo cp /opt/clipper/scripts/refresh-youtube-cookies.mjs /opt/puppeteer-tools/refresh-youtube-cookies.mjs
sudo chmod 644 /opt/puppeteer-tools/refresh-youtube-cookies.mjs
```

Check that the `clipper` user can run it (this should print `v22` or newer):

```
sudo -u clipper /usr/bin/node --version
```

### 9.2 The Google sign-in profile (one time, and again when the login expires)

Shortcut: once the repo is on the server, `sudo /opt/clipper/scripts/login-screen.sh start` does steps 1 to 4 below, and `stop` does step 9. Step 5 to 8 are the same, using the laptop commands in COMMAND.md.

The app keeps the browser profile in `/var/lib/clipper/youtube-profile`. You sign in to Google on the server once, and that session is then reused. It is not guaranteed to last: Google can end it at any time (for example after a password change, "sign out of all sessions", or unusual-activity checks), and each refresh works on a copy of the profile, so Google's rotated cookies do not always reach the saved profile. The server has no screen, so use a virtual screen and a remote viewer:

1. **Install the screen tools:**
   ```
   sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends xvfb x11vnc openbox fonts-liberation
   ```
2. **Create a VNC password file** (only `clipper` can read it):
   ```
   PW=$(openssl rand -base64 18 | tr -dc A-Za-z0-9 | cut -c1-16)
   echo "$PW" | sudo -u clipper tee /var/lib/clipper/vnc-secret.txt >/dev/null
   sudo chmod 600 /var/lib/clipper/vnc-secret.txt
   sudo -u clipper x11vnc -storepasswd "$PW" /var/lib/clipper/vnc.passwd >/dev/null 2>&1
   sudo chmod 600 /var/lib/clipper/vnc.passwd && unset PW
   ```
3. **Start the virtual screen, window manager, and VNC server** (VNC listens on the server's localhost only):
   ```
   sudo -u clipper setsid nohup Xvfb :99 -screen 0 1280x800x24 >/tmp/xvfb.log 2>&1 </dev/null &
   sleep 2
   sudo -u clipper env DISPLAY=:99 setsid nohup openbox >/tmp/openbox.log 2>&1 </dev/null &
   sudo -u clipper env DISPLAY=:99 setsid nohup x11vnc -display :99 -localhost -rfbauth /var/lib/clipper/vnc.passwd -forever -shared -rfbport 5900 >/tmp/x11vnc.log 2>&1 </dev/null &
   ```
4. **Start Chrome on that profile:**
   ```
   sudo -u clipper env DISPLAY=:99 setsid nohup /opt/puppeteer-tools/cache/chrome/linux-*/chrome-linux64/chrome --no-sandbox --user-data-dir=/var/lib/clipper/youtube-profile --no-first-run --disable-gpu --window-size=1200,760 https://accounts.google.com/ >/tmp/chrome-login.log 2>&1 </dev/null &
   ```
   `--no-sandbox` is needed on Ubuntu 26.04, where AppArmor blocks Chrome's sandbox. It only applies to this sign-in window.
5. **On your laptop**, open a Command Prompt and keep it open (this is the tunnel; it prints nothing):
   ```
   ssh -i C:\Users\YOU\.ssh\clipper.pem -N -L 5900:127.0.0.1:5900 ubuntu@YOUR-SERVER-IP
   ```
6. **Get the VNC password** in a second Command Prompt (not the server window):
   ```
   ssh -i C:\Users\YOU\.ssh\clipper.pem ubuntu@YOUR-SERVER-IP "sudo cat /var/lib/clipper/vnc-secret.txt"
   ```
7. **Install a VNC viewer.** TigerVNC Viewer is free (tigervnc.org, or the SourceForge "stable" folder for the Windows installer). Open it, connect to `localhost:5900`, and enter the password from step 6.
8. **Sign in to Google** in the Chrome window, with your keyboard. Complete any "confirm it's you" steps. The password is typed by you only.
9. **Stop the screen** when you are done:
   ```
   sudo pkill -u clipper -f "chrome-linux64/chrome"
   sudo pkill -u clipper x11vnc
   sudo pkill -u clipper openbox
   sudo pkill -u clipper Xvfb
   sudo rm -f /var/lib/clipper/vnc-secret.txt /var/lib/clipper/vnc.passwd
   ```
   Close the tunnel window.

### 9.3 Check the login works

Set the Puppeteer cache for the test (the services already have it in `clipper.env`):

```
VAL=$(sudo grep "^PUPPETEER_CACHE_DIR=" /etc/clipper/clipper.env | cut -d= -f2-)
sudo -u clipper env PUPPETEER_CACHE_DIR="$VAL" bash -c "
  rm -rf /tmp/yt-test-profile; cp -a /var/lib/clipper/youtube-profile /tmp/yt-test-profile
  cd /opt/puppeteer-tools
  /usr/bin/node refresh-youtube-cookies.mjs --profile /tmp/yt-test-profile --out /tmp/yt-test-cookies.txt
  rm -rf /tmp/yt-test-profile /tmp/yt-test-cookies.txt"
```

It should print `wrote N cookies` with N in the twenties. Then paste a YouTube link into a new project. If YouTube blocks it, the app refreshes the cookies once and retries on its own.

### 9.4 When the login expires

The sign-in can end at any time, and the app cannot tell in advance when it will. If YouTube links start failing with "not a bot" and the refresh does not help, repeat section 9.2. The profile folder is replaced by the new sign-in, so keep a backup of the old folder if you need it.

Alternative without a screen: export a cookies file from your laptop's Chrome with the "Get cookies.txt LOCALLY" extension while signed in to YouTube, and upload it on the **Setup** page. The file is saved to `/var/lib/clipper/youtube-cookies.txt`. Treat that file as a password.

---

## 10. Deploying a new version of the code

Do this on **every** server that runs the app: the main server and each worker server. A worker server has only the `clipper-worker` service, so the website restart is skipped there.

Do this from your laptop after pushing to git:

1. **Back up the current code** on the server:
   ```
   TS=$(date +%Y%m%d-%H%M%S)
   sudo tar -czf /home/ubuntu/pre-code-$TS.tgz -C /opt/clipper clipper web
   ```
2. **Update from git:**
   ```
   cd /opt/clipper && sudo git pull --ff-only
   sudo /opt/clipper/.venv/bin/pip install -r requirements.txt
   sudo chown -R root:root /opt/clipper
   ```
3. **Restart and check:**
   ```
   sudo systemctl restart clipper clipper-worker
   sleep 4; systemctl is-active clipper clipper-worker
   curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1/api/health
   ```
   If the health check is not `200`, put the backup back:
   `sudo tar -xzf /home/ubuntu/pre-code-$TS.tgz -C /opt/clipper && sudo systemctl restart clipper clipper-worker`.

If the server has no git checkout (for example you copied files by hand), use `scp` to upload a `.tgz` of the `clipper` and `web` folders and extract it into `/opt/clipper`, the same way.

---

## 11. Backups and the disk

- **Automatic backups:** the main server writes a backup every `CLIPPER_BACKUP_EVERY_HOURS` hours (default 168, weekly) into `/var/lib/clipper/backups`, and keeps the last `CLIPPER_BACKUP_KEEP` (default 8). With PostgreSQL the backup is a `pg_dump` of the `clipper` database, so the main server needs `postgresql-client` (section 16.2). Worker servers set `CLIPPER_BACKUP_EVERY_HOURS=0`. To run one by hand:
  ```
  sudo -u clipper bash -c "set -a; . /etc/clipper/clipper.env; set +a; cd /opt/clipper && /opt/clipper/.venv/bin/python -m clipper backup"
  ```
- **Copy backups off the server** from time to time (`scp`), and keep the master key separately. A backup does not contain the master key.
- **Disk space:** check with `df -h /`. Uploads are removed after 7 days (`CLIPPER_UPLOAD_RETENTION_DAYS`); clips stay until you delete them. Remove old `pre-code-*.tgz` files in `/home/ubuntu` when you no longer need them.
- **Stop the server when idle:** EC2 → Instance state → Stop. Start it again when you need it. The Elastic IP stays the same.

---

## 12. Logs and everyday checks

```
sudo journalctl -u clipper -n 100 --no-pager
sudo journalctl -u clipper-worker -n 100 --no-pager
sudo journalctl -u clipper-worker -f
systemctl is-active clipper clipper-worker
free -h && df -h /
```

---

## 13. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Website does not open | Service stopped, or security group closed port 80 | `systemctl status clipper`; check section 1.3 |
| `Permission denied: /opt/clipper/data` | Preflight run without the settings file | Run preflight with the settings loaded (section 7.1) |
| Clips do not play in the browser | Old storage setting or wrong region | Check `CLIPPER_S3_REGION` matches the bucket |
| YouTube: "Sign in to confirm you're not a bot" | No login, or the login expired | Section 9.2 or 9.4 |
| Refresh says "could not be copied" | Old Chrome lock files | Fixed in the current code (commit `31a8e39` and later). Update the code. |
| Refresh says "Could not find chrome-headless-shell" | `PUPPETEER_CACHE_DIR` not set for the service | Check section 6 and restart the services |
| YouTube: "requested merging ... ffmpeg is not installed" | ffmpeg missing | `sudo apt-get install -y ffmpeg` |
| Whisper errors about `metadata_errors` | `av` 17 or newer | `sudo /opt/clipper/.venv/bin/pip install "av>=11,<17"` |
| Chrome exits with "No usable sandbox" | Ubuntu AppArmor blocks Chrome's sandbox | Start Chrome with `--no-sandbox` (section 9.2, step 4) |
| Server out of disk | Old backups or code tarballs | Section 11 |
| Sign-in page shows old version | Browser cache | Reload the page |

---

## 14. Security checklist

- SSH only from your own IP (security group). Port 5900 is never opened to the internet.
- Never commit to git: `.env`, `*cookies*.txt`, `data/`, the `youtube-profile` folder, `*.pem`, the master key, or VNC password files. The repo's `.gitignore` covers most of these; check `git status` before every commit.
- Keep the master key and the SSH key in a password manager or other private storage.
- Close registration after the administrator exists.
- Stop the instance when not in use. Watch the budget alert.
- When a password or key is pasted into a chat or file by mistake, change it right away.

---

## 15. Optional: HTTPS with a domain

1. Buy a domain (any registrar). Create an `A` record that points to `YOUR-SERVER-IP`.
2. Install Caddy (`sudo apt-get install -y caddy`), using `deploy/Caddyfile` from the repo with your domain in place of `clips.example.com`.
3. Set `CLIPPER_HOST=127.0.0.1` and `CLIPPER_PORT=8000` in `clipper.env` and the unit file, so the app is reachable only through Caddy.
4. Set `CLIPPER_COOKIE_SECURE=true`.
5. Open port 443 in the security group (section 1.3).

---

---

## 16. Several servers sharing one database

This section is for running more than one server. One server can only transcribe and render one video at a time. Adding worker servers makes it faster, and the Google login stays on the main server.

### 16.1 How the servers split the work

| Server | Runs | Holds the Google login |
|---|---|---|
| Main (`clipper` service + `clipper-worker`) | Website, YouTube downloads, PostgreSQL | Yes |
| Worker 1 and worker 2 (`clipper-worker` only) | Transcribe, plan, render | No |

- Every server reads and writes the same PostgreSQL database on the main server, over the private network (the VPC address range, `172.31.0.0/16` in a default VPC).
- Videos are stored in the S3 bucket. A YouTube download happens only on the main server; it saves the video to S3, and the other servers read it from there.
- Each server only takes the job types in `CLIPPER_WORKER_JOB_TYPES`. Downloads are never sent to the worker servers.

### 16.2 Main server: install PostgreSQL

Run on the main server:

```
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y postgresql postgresql-client
```

Create the app login and the database. Generate the password on the server and keep it in a root-only file. Do not paste it into chat or a repository:

```
PW=$(openssl rand -base64 30 | tr -dc A-Za-z0-9 | cut -c1-32)
printf '%s\n' "$PW" | sudo tee /root/clipper_app.pw >/dev/null && sudo chmod 600 /root/clipper_app.pw
sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE clipper_app LOGIN"
printf "ALTER ROLE clipper_app PASSWORD '%s';\n" "$PW" | sudo -u postgres psql -q -f -
sudo -u postgres psql -c "CREATE DATABASE clipper OWNER clipper_app"
unset PW
```

Let the server listen on its private address, and allow the app login from the VPC only. Replace `MAIN-PRIVATE-IP` with the server's private address and `VPC-CIDR` with the VPC range (for example `172.31.0.0/16`):

```
CONF=/etc/postgresql/18/main/postgresql.conf
HBA=/etc/postgresql/18/main/pg_hba.conf
sudo sed -i -E "s|^#?listen_addresses *=.*|listen_addresses = 'localhost,MAIN-PRIVATE-IP'|" $CONF
echo "host clipper clipper_app VPC-CIDR scram-sha-256" | sudo tee -a $HBA >/dev/null
sudo systemctl restart postgresql
ss -ltn | grep 5432
```

The output should show `MAIN-PRIVATE-IP:5432` and `127.0.0.1:5432`. Nothing else should listen on 5432.

**Security group:** on the main server, add an **inbound** rule: type PostgreSQL, TCP 5432, source `VPC-CIDR`. The rule must be under *Inbound rules*. A rule under *Outbound rules* does nothing for incoming connections.

Check the port from a worker server (it should print `open`):

```
timeout 5 bash -c 'echo > /dev/tcp/MAIN-PRIVATE-IP/5432' && echo open || echo blocked
```

### 16.3 Each worker server

1. **Launch** an instance as in section 1.4: same key pair, same VPC, and the same security group rules for SSH (your IP only). Attach `clipper-server-role` (Actions → Security → Modify IAM role). Without the role the server has no S3 access.
2. **Packages:**
   ```
   sudo apt-get update
   sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends python3-venv python3-pip ffmpeg unzip
   ```
   Skip `apt-get update` and the install fails with "Package ... has no installation candidate".
3. **User and folders:**
   ```
   sudo useradd --system --home /opt/clipper --shell /usr/sbin/nologin clipper
   sudo mkdir -p /opt/clipper /etc/clipper /var/lib/clipper/.cache/huggingface
   sudo chown -R clipper:clipper /var/lib/clipper
   ```
4. **Code:** from your laptop, pack the code and copy it over (the same files as section 10):
   ```
   tar --force-local --exclude=__pycache__ -czf worker-code.tgz clipper web scripts requirements.txt
   scp -i C:\Users\YOU\.ssh\clipper.pem worker-code.tgz ubuntu@WORKER-PUBLIC-IP:/home/ubuntu/
   ```
   On the worker: `sudo tar -xzf /home/ubuntu/worker-code.tgz -C /opt/clipper && sudo chown -R root:root /opt/clipper`.
5. **Effects:** copy the effects folder from the main server, so the same effects are used everywhere. Run this from your laptop, passing the main server's public address and the worker's public address:
   ```
   ssh -i C:\Users\YOU\.ssh\clipper.pem ubuntu@MAIN-PUBLIC-IP "sudo tar -C /opt/clipper -cf - effects" | ssh -i C:\Users\YOU\.ssh\clipper.pem ubuntu@WORKER-PUBLIC-IP "sudo tar -C /opt/clipper -xf - && sudo chown -R root:root /opt/clipper/effects"
   ```
6. **Python packages:**
   ```
   sudo python3 -m venv /opt/clipper/.venv
   sudo /opt/clipper/.venv/bin/pip install -r /opt/clipper/requirements.txt faster-whisper "av>=11,<17" boto3 "psycopg[binary]"
   ```
7. **Settings:** copy the main server's settings file through a pipe, so the master key is never shown, then change the worker-specific lines:
   ```
   ssh -i C:\Users\YOU\.ssh\clipper.pem ubuntu@MAIN-PUBLIC-IP "sudo cat /etc/clipper/clipper.env" | ssh -i C:\Users\YOU\.ssh\clipper.pem ubuntu@WORKER-PUBLIC-IP "sudo install -m 640 -o root -g clipper /dev/stdin /etc/clipper/clipper.env"
   ```
   Then on the worker, remove the old database, port, host and worker lines and add these (the password goes in the URL; use the same password as section 16.2, URL-encoded):
   ```
   CLIPPER_DATABASE_URL=postgresql://clipper_app:URL-ENCODED-PASSWORD@MAIN-PRIVATE-IP:5432/clipper
   CLIPPER_WORKER_JOB_TYPES=transcribe,render,plan
   CLIPPER_RUN_WORKER=false
   CLIPPER_BACKUP_EVERY_HOURS=0
   HF_HOME=/var/lib/clipper/.cache/huggingface
   ```
   - `CLIPPER_BACKUP_EVERY_HOURS=0`: backups run on the main server only. Without this the worker's backup step fails with "pg_dump was not found".
   - `HF_HOME`: the Whisper model cache must be somewhere the clipper user can write. Without it transcription fails with "Permission denied (os error 13)".
   - The password is in the settings file only, so the file stays `root:clipper`, mode `640`.
8. **Worker service:**
   ```
   sudo cp /opt/clipper/deploy/clipper-worker.service /etc/systemd/system/   # or copy the file from the repo
   sudo mkdir -p /etc/systemd/system/clipper-worker.service.d
   printf '[Service]\nEnvironment=PATH=/opt/clipper/.venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n' | sudo tee /etc/systemd/system/clipper-worker.service.d/path.conf >/dev/null
   sudo systemctl daemon-reload && sudo systemctl enable --now clipper-worker
   sudo journalctl -u clipper-worker -n 20 --no-pager
   ```
   The log should say `Worker running with concurrency ...` and show no errors.

### 16.4 Test each worker before relying on it

1. **Routing:** on the worker, the claim must skip downloads. The worker's own settings decide this; the check is covered by `tests/test_job_routing.py` in the repo.
2. **Full pipeline:** stop the other workers so this server does the work, then run the check:
   ```
   sudo systemctl stop clipper-worker     # on the other worker servers, if you want to prove this one alone
   sudo -u clipper bash -c "cd /opt/clipper && /opt/clipper/.venv/bin/python -I /opt/clipper/scripts/e2e_pipeline_check.py"
   ```
   It must end with `cleaned up; result: done`. It uploads a 20-second test video, transcribes it, plans two clips, renders them, checks that the files are in S3, and deletes everything it made. Start the other workers again afterwards.

   The check uses a synthetic transcript for the planning step, because the test video has no speech. The transcription step is checked separately, by a job on a real video.

### 16.5 Copying the database (migration)

`scripts/sqlite_to_postgres.py` copies every table from the SQLite file into PostgreSQL and compares row counts. It empties the target first, so point it at a new or scratch database:

```
sudo cp /var/lib/clipper/clipper.db /tmp/clipper-copy.db && sudo chown clipper:clipper /tmp/clipper-copy.db
sudo -u clipper /opt/clipper/.venv/bin/python -I /opt/clipper/scripts/sqlite_to_postgres.py /tmp/clipper-copy.db "postgresql://clipper_app:URL-ENCODED-PASSWORD@127.0.0.1:5432/clipper_test"
sudo rm -f /tmp/clipper-copy.db
```

It prints one line per table with the SQLite and PostgreSQL counts, and ends with `done`. Any `MISMATCH` line means the copy must not be used.

### 16.6 Switching the live site to PostgreSQL

The live site runs on PostgreSQL now (switched and checked on the date recorded in the commit log). The steps below are the ones used, for reference and for a repeat. The SQLite file stays on the server, so you can roll back.

1. Stop the site: `sudo systemctl stop clipper clipper-worker`.
2. Copy the SQLite file to a backup: `sudo cp /var/lib/clipper/clipper.db /var/lib/clipper/clipper.db.before-postgres`.
3. Copy the data into the empty `clipper` database with `scripts/sqlite_to_postgres.py` (section 16.5). Check every line says `ok`.
4. On the main server, add `CLIPPER_DATABASE_URL=postgresql://clipper_app:URL-ENCODED-PASSWORD@127.0.0.1:5432/clipper` to `/etc/clipper/clipper.env`, and `CLIPPER_WORKER_JOB_TYPES` stays empty there (the main server takes every type).
5. Start the services: `sudo systemctl start clipper clipper-worker`, then check `curl -s http://127.0.0.1/api/health` returns `200`, sign in, and open a project.
6. **Rollback:** remove the `CLIPPER_DATABASE_URL` line, restart both services, and the site is back on the SQLite file.

Worker servers were pointed at the same database after the main server, using the URL in section 16.3.

### 16.7 Known limits

- Fixed: a worker now filters queued jobs by its own job types in the database, so downloads queued first cannot hide other work (commit `4852ca0`).
- Each server has its own heavy-job limit (`CLIPPER_HEAVY_JOBS`). Two workers run twice as many heavy jobs as one.
- The Google login still expires (section 9.4). Only the main server can refresh it.
- Security groups: the SSH rule on every server must be limited to your own IP. This is a console change; the laptop's AWS account cannot change security groups.
- PostgreSQL's default local rules (`127.0.0.1`, scram-sha-256) let the main server connect on localhost. Keep the `pg_hba.conf` rule for the VPC narrow; do not open it to `0.0.0.0/0`.
- The worker servers' SSH access should be limited to your own IP, like the main server.

---

## 17. Effects library, clip features and disk care

### 17.1 Effects library

- The sound and visual files live in `effects/<theme>/sfx/` and `effects/<theme>/broll/`. Git ignores them (`effects/**/sfx/**`, `effects/**/broll/**`); the manifests (`effects/<theme>/manifest.json`) are committed.
- To make or refresh the placeholder library, run `python scripts/make_placeholder_effects.py` on the laptop (it needs `imageio_ffmpeg`). The script merges into each manifest, so licensed or Kenney entries stay. Entries with the same file name are replaced.
- Copy the library to a server (run on the laptop from the repo folder):

  ```
  tar -cf effects-release.tar effects
  scp -i C:\Users\hp\.ssh\clipper.pem effects-release.tar ubuntu@SERVER_IP:/tmp/
  ssh -i C:\Users\hp\.ssh\clipper.pem ubuntu@SERVER_IP "sudo tar -xf /tmp/effects-release.tar -C /opt/clipper && sudo chown -R clipper:clipper /opt/clipper/effects && sudo systemctl restart clipper clipper-worker"
  ```

- **Every machine needs the whole `effects/` folder**, including the laptop. The app lists a theme from its `manifest.json` alone, so a machine with only the manifests still shows every theme. The sound and visual files are needed to play them: a missing file shows in the rescan warnings as "missing on disk" and is skipped.
- **Fetching the files on a new computer:** copy the `effects/` folder from the repo (or from another machine), or run `python scripts/make_placeholder_effects.py` in the repo to make them again. Then rescan from Setup. Copying the folder is faster and keeps any licensed files you have added.
- **Laptop (this project folder):** keep `effects/` identical to the repo copy. Copy the whole folder with `xcopy /E /I /Y effects "C:\Users\hp\Desktop\ai clipper\clipper-ec2\effects"` (run from the repo folder), then open Setup and click "Rescan library".
- Only the main server needs the restart to rescan: it uploads new effects to S3, and the workers read them from there. The log shows `Effect library: N effects in M themes`.
- The sounds and visuals are **synthesised placeholders**. Replace any of them with licensed files, keep the `license` and `source` fields in the manifest, then rescan from the Setup page.

### 17.2 Clip options

- Jump cuts, sound hits and emphasis captions are all off by default. Turn any of them on in the generate form, or in a clip's "Edit this clip" panel, then press "Apply to this clip".
- The same three options are on the "How do you want to make the clips?" card, so "Let the AI do it" can run with or without them. All three are unticked there. "Set it myself" shows the full settings form, which has the same options.
- Regenerating keeps the previous render. "Use previous version" swaps back (both files and their settings).
- **Cancel a generation.** While a project is planning or rendering, its progress card has a "Cancel generation" button (`POST /api/projects/{id}/cancel`). It marks the queued and running plan and render jobs as cancelled and removes the clips they made. The project goes back to its clip settings, so you can change them and press Generate again without waiting. A plan that was already running checks before it saves clips, so it cannot start renders after the cancel. A render already in progress may finish its current step, but its result is dropped because its clip is gone.
- **Hashtags.** Each clip's copy has its own hashtags list, kept apart from the title and description. The clip card shows them in a "Hashtags" block with a "Copy hashtags" button, which copies them with the # signs. The language model returns them with the title and description. Without a model, they are the clip's most common content words. Up to 8 tags, letters and digits only, no repeats. Each saved copy version keeps its own hashtags, so "Use this" switches them too. Code: `clean_hashtags` and `_hashtags_from` in `clipper/copy.py`. Tests: `tests/test_copy_hashtags.py`.
- Trigger words for sound hits are in `HIT_CATEGORY` in `clipper/clipfx.py`; the emphasis list is `EMPHASIS_WORDS` there too.

### 17.3 Shared link cache

- A link that was downloaded before is reused by any project (YouTube by video ID, direct links by exact URL). The copy is under `media/` in storage, and its transcript is in the `media_cache` table.
- Signed or expiring URLs get a new ID each time, so they are downloaded again.
- Nothing deletes these copies yet. Plan a retention rule before the bucket grows.

### 17.4 Disk space on the servers

- Each server has an 8 GB root disk. The S3 download cache is pruned: copies older than 6 hours are deleted before each new download. If a worker still runs out of space, check `sudo du -sh /var/lib/clipper/s3-cache /var/lib/clipper/work`.
- The main server also holds the Puppeteer install and the OS. Clear the apt cache with `sudo apt-get clean` when it passes 80%.

### 17.5 Changing a user's password (admin)

- On the Admin page, use "Change a user's password": pick the user, type a new password of at least 10 characters, and press Change password. That user is signed out everywhere, and the reset is recorded in the audit list (without the password).
- The admin changes their own password on the Account page. Another admin's password cannot be changed from the Admin page.

## Appendix A: what each setting does

| Setting | Default | Meaning |
|---|---|---|
| `CLIPPER_MODE` | `local` | `vps` for a server |
| `CLIPPER_MASTER_KEY` | none | Encrypts saved API keys. Keep a copy. |
| `CLIPPER_ADMIN_EMAIL` | none | Account that becomes administrator |
| `CLIPPER_ALLOW_REGISTRATION` | `true` | Allow new sign-ups (set to `false` once the admin exists) |
| `CLIPPER_STORAGE` | depends on mode | `s3` for the bucket |
| `CLIPPER_TRANSCRIPTION_ENGINE` | `local` | Whisper on this machine |
| `CLIPPER_WHISPER_MODEL` | `base` | Smallest good model for 4 GB RAM |
| `CLIPPER_RUN_WORKER` | `true` | `false` on the website service so the worker runs separately |
| `CLIPPER_PORT` | 8000 | 80 on the live server (needs the capability in section 7) |
| `CLIPPER_HEAVY_JOBS` | 1 on 2 CPUs | Transcribing and rendering at once |
| `CLIPPER_LIGHT_JOBS` | 3 | Planning and downloads at once |
| `CLIPPER_ALLOW_PLATFORM_LINKS` | `false` | YouTube links (the Admin switch in the database overrides this) |
| `CLIPPER_UPLOAD_RETENTION_DAYS` | 7 | Raw uploads removed after this many days |
| `CLIPPER_BACKUP_EVERY_HOURS` | 168 | Automatic backup interval |
| `CLIPPER_BACKUP_KEEP` | 8 | Backups kept |
| `PUPPETEER_CACHE_DIR` | none | Where the Puppeteer Chrome is, for the cookie refresh |

## Appendix B: where things live on the server

| Path | What | Who can read |
|---|---|---|
| `/opt/clipper` | Code and the Python environment (`.venv`) | Everyone |
| `/etc/clipper/clipper.env` | Settings and master key | `root` and `clipper` |
| `/var/lib/clipper/clipper.db` | Database | `clipper` only |
| `/var/lib/clipper/youtube-profile` | Google sign-in profile (a password) | `clipper` only |
| `/var/lib/clipper/youtube-cookies.txt` | Cookies file (a password) | `clipper` only |
| `/var/lib/clipper/backups` | Automatic backups | `clipper` only |
| `/opt/puppeteer-tools` | Puppeteer and Chrome for the cookie refresh | Everyone |
| `/etc/systemd/system/clipper*.service` | The two services | Everyone |
| `/var/lib/postgresql/18/main` | PostgreSQL data (the `clipper` database) | `postgres` only |
| `/etc/postgresql/18/main/pg_hba.conf` | Who may connect to PostgreSQL, and from where | `root` / `postgres` |
| `/root/clipper_app.pw` | Password of the database login used by all servers | `root` only |
| `/var/lib/clipper/clipper.db.before-postgres` | SQLite copy from just before the switch (rollback) | `clipper` only |
