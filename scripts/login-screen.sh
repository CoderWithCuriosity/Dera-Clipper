#!/bin/bash
# Opens or closes the Google sign-in screen on the main server.
#   sudo /opt/clipper/scripts/login-screen.sh start   -> virtual screen, VNC (localhost only), Chrome on the YouTube profile
#   sudo /opt/clipper/scripts/login-screen.sh stop    -> closes Chrome, VNC and the screen, deletes the VNC password
# The VNC password is written to /var/lib/clipper/vnc-secret.txt (readable by the clipper user only).
set -e
CHROME=$(ls -d /opt/puppeteer-tools/cache/chrome/linux-*/chrome-linux64/chrome 2>/dev/null | head -1)
PROFILE=/var/lib/clipper/youtube-profile
SECRET=/var/lib/clipper/vnc-secret.txt
PASSFILE=/var/lib/clipper/vnc.passwd

case "${1:-}" in
  start)
    if pgrep -u clipper -f "x11vnc" >/dev/null; then echo "already running"; exit 0; fi
    [ -n "$CHROME" ] || { echo "Chrome not found under /opt/puppeteer-tools/cache"; exit 1; }
    PW=$(openssl rand -base64 18 | tr -dc A-Za-z0-9 | cut -c1-16)
    printf '%s\n' "$PW" > "$SECRET"; chown clipper:clipper "$SECRET"; chmod 600 "$SECRET"
    sudo -u clipper x11vnc -storepasswd "$PW" "$PASSFILE" >/dev/null 2>&1
    chown clipper:clipper "$PASSFILE"; chmod 600 "$PASSFILE"
    unset PW
    sudo -u clipper setsid nohup Xvfb :99 -screen 0 1280x800x24 >/tmp/xvfb.log 2>&1 </dev/null &
    sleep 2
    sudo -u clipper env DISPLAY=:99 setsid nohup openbox >/tmp/openbox.log 2>&1 </dev/null &
    sudo -u clipper env DISPLAY=:99 setsid nohup x11vnc -display :99 -localhost -rfbauth "$PASSFILE" -forever -shared -rfbport 5900 >/tmp/x11vnc.log 2>&1 </dev/null &
    sleep 2
    sudo -u clipper env DISPLAY=:99 setsid nohup "$CHROME" --no-sandbox --user-data-dir="$PROFILE" --no-first-run --disable-gpu --window-size=1200,760 https://accounts.google.com/ >/tmp/chrome-login.log 2>&1 </dev/null &
    sleep 4
    echo "screen started. Next: open the SSH tunnel on your laptop, then connect the VNC viewer to localhost:5900"
    ;;
  stop)
    pkill -u clipper -f "chrome-linux64/chrome" || true
    pkill -u clipper x11vnc || true
    pkill -u clipper openbox || true
    pkill -u clipper Xvfb || true
    sleep 2
    rm -f "$SECRET" "$PASSFILE"
    echo "screen stopped; VNC password removed"
    ;;
  *)
    echo "usage: $0 start|stop"; exit 2 ;;
esac
