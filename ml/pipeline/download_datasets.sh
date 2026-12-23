#!/bin/sh
# Download the two public bug datasets from Zenodo (CC BY 4.0) into
# ml/data/raw and check them against the checksums used for 3.3.
set -eu
cd "$(dirname "$0")/../data" && mkdir -p raw/manysstubs4j raw/pysstubs && cd raw
get() { curl -sS -f -A "dataset-fetch" -L -o "$2/$3" "https://zenodo.org/api/records/$1/files/$3/content"; }
for f in sstubsLarge README.txt license_text; do get 3653444 manysstubs4j "$f"; done
for f in pysstubs.csv README.md; do get 4589607 pysstubs "$f"; done
shasum -a 256 -c <<SUMS
5da7d44c3238ee9f69b897b1fc69e8d0e251cff584b57098aae022d962148bc2  manysstubs4j/sstubsLarge
ac58971a44cf88037cb47cb1fa43ef4e14a4dccafcfe5f9c3b551320b989bc23  pysstubs/pysstubs.csv
SUMS
