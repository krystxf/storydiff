#!/usr/bin/env bash
# Installs Playwright's Chromium for the screenshots.
#
# `playwright install --with-deps` runs `apt-get update` first, which fails the whole job when
# any package mirror on the runner has a bad moment. GitHub-hosted runners already have the
# system libraries Chromium needs, so download the browser alone, check that it starts, and
# only install system packages when it does not (a bare self-hosted runner, for example).
#
# Run from a directory where the `playwright` package is installed.
set -euo pipefail

npx playwright install chromium

starts() {
  node --input-type=module -e "
    import { chromium } from 'playwright';
    const browser = await chromium.launch();
    await browser.close();
  " 2>/dev/null
}

if starts; then
  echo "Chromium starts; no system packages needed."
else
  echo "Chromium does not start yet; installing its system packages."
  npx playwright install-deps chromium
  starts || { echo "::error::Chromium still does not start after installing its system packages."; exit 1; }
fi
