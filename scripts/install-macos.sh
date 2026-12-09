#!/usr/bin/env bash
# Installs F&O MACD Monitor as a macOS login item: it starts when you log in,
# restarts if it ever stops, and serves the dashboard at http://localhost:8765.
#
#   ./install-macos.sh                     uses ./macd-monitor next to this script (release zip)
#   ./install-macos.sh path/to/macd-monitor
#
# Run it again to update to a new build. Uninstall with ./uninstall-macos.sh.
set -euo pipefail

SRC_BIN="${1:-$(cd "$(dirname "$0")" && pwd)/macd-monitor}"
if [[ ! -f "$SRC_BIN" ]]; then
  echo "Binary not found: $SRC_BIN" >&2
  echo "Build it with scripts/build.sh macos, or download a release zip." >&2
  exit 1
fi

APP_DIR="$HOME/Library/Application Support/MACD Monitor"
BIN="$APP_DIR/bin/macd-monitor"
LABEL="com.macdmonitor.monitor"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

mkdir -p "$APP_DIR/bin" "$HOME/Library/LaunchAgents"
cp "$SRC_BIN" "$BIN"
chmod +x "$BIN"
# Downloaded files are quarantined by macOS; this one was chosen by you, so allow it to run.
xattr -d com.apple.quarantine "$BIN" 2>/dev/null || true

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$BIN</string><string>--background</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>/dev/null</string>
  <key>StandardErrorPath</key><string>$APP_DIR/stderr.log</string>
</dict>
</plist>
EOF

# Replace any running copy (bootout is asynchronous, so wait until it is gone).
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
for _ in $(seq 1 20); do
  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break
  sleep 0.5
done
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl kickstart "$DOMAIN/$LABEL" 2>/dev/null || true

echo "MACD Monitor is installed and running; it starts automatically when you log in."
echo "Dashboard: http://localhost:8765"
echo "Settings, alerts and log: $APP_DIR"
