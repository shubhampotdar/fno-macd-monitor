#!/usr/bin/env bash
# Stops F&O MACD Monitor and removes the login item. Settings and alert history are kept
# in ~/Library/Application Support/MACD Monitor; delete that folder to remove them too.
set -euo pipefail

LABEL="com.macdmonitor.monitor"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
rm -f "$HOME/Library/Application Support/MACD Monitor/bin/macd-monitor"
echo "MACD Monitor stopped and removed from login items."
