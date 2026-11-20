#!/bin/bash
# Start Tilt Pilot full screen in Chrome kiosk mode. Quit with Cmd+Q.
# A separate Chrome profile makes the kiosk flags work even while Chrome is already open.
DIR="$(cd "$(dirname "$0")" && pwd)"
open -na "Google Chrome" --args \
  --kiosk \
  --user-data-dir="$HOME/Library/Application Support/TiltPilotKiosk" \
  --autoplay-policy=no-user-gesture-required \
  --no-first-run --no-default-browser-check \
  "$DIR/tilt_pilot_keyboard.html"
