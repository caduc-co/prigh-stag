#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for asset in dist/{agent.mjs,server.mjs,web.mjs,index.html,style.css}; do
  [[ -s "$asset" ]] || { echo "Missing $asset. Build the application first." >&2; exit 1; }
done
nix shell nixpkgs#nodejs_24 -c .compiler/bootstrap/node .compiler/bootstrap/seed/stag2_build.mjs compile --target=js -o dist/browser_tests.mjs browser_tests
PLAYWRIGHT_DRIVER=$(nix build --no-link --print-out-paths nixpkgs#playwright-driver)
PLAYWRIGHT_BROWSERS_PATH=$(nix build --no-link --print-out-paths nixpkgs#playwright-driver.browsers-chromium)
export PLAYWRIGHT_DRIVER PLAYWRIGHT_BROWSERS_PATH
exec nix shell nixpkgs#nodejs_24 -c node dist/browser_tests.mjs
