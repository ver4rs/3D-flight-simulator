@echo off
rem Start Tilt Pilot full screen in Chrome kiosk mode. Quit with Alt+F4.
rem A separate Chrome profile makes the kiosk flags work even while Chrome is already open.
start "" chrome --kiosk --user-data-dir="%LOCALAPPDATA%\TiltPilotKiosk" --autoplay-policy=no-user-gesture-required --no-first-run --no-default-browser-check "%~dp0tilt_pilot_keyboard.html"
