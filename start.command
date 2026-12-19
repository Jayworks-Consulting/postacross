#!/bin/bash
# Double-click launcher for macOS. Keep this file with Unix line endings.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22.13 or newer is required. Get it from https://nodejs.org"
  read -r -p "Press Return to close."
  exit 1
fi
(sleep 1; open http://localhost:3611) &
node server.js
read -r -p "PostAcross has stopped. Press Return to close."
