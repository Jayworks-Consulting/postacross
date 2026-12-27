#!/bin/bash
# Double-click launcher for macOS. Keep this file with Unix line endings.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22.13 or newer is required. Get it from https://nodejs.org"
  read -r -p "Press Return to close."
  exit 1
fi
if ! node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"; then
  echo "Your Node.js is too old. PostAcross needs 22.13 or newer from https://nodejs.org"
  read -r -p "Press Return to close."
  exit 1
fi
(sleep 2; open http://localhost:3611) &
node server.js
read -r -p "PostAcross has stopped. Press Return to close."
