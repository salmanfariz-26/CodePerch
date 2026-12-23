#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if ! xcode-select -p > /dev/null 2>&1; then
    echo "Install Apple Command Line Tools using xcode-select --install and try again."
    read -r -p "Press Return to close."
    exit 1
fi
./scripts/bundle.sh
open dist/CodePerch.app
