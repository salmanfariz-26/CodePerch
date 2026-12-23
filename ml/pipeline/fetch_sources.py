"""Download the public source files behind the real bug records.

ManySStuBs4J (Java) gives the GitHub project, commit and file path of each fix.
PySStuBs (Python) gives the project and the Git blob ids of the file before
and after each fix. This script fetches:

* every SWAP_ARGUMENTS record's file at the buggy commit (the real bugs), and
* a capped, seeded sample of other fixed files from the same datasets, which
  serve as a corpus of real, presumably correct calls.

Files are cached under ml/data/raw/files/ by a hash of their address, so the
script can be stopped and re-run. Nothing is uploaded. GitHub's blob API is
called with the token of the local `gh` login (read-only, never printed),
because PySStuBs only records blob ids.

    ml/.venv/bin/python ml/pipeline/fetch_sources.py [--java 2500] [--python 2500]
"""
from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import json
import os
import random
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
CACHE = RAW / "files"
INDEX = RAW / "index.jsonl"
USER_AGENT = "codeperch-dataset-builder"
SEED = 33
PER_PROJECT = 8  # cap so a few huge projects cannot dominate the corpus
# python.org builds of Python ship without a CA store; use the OS bundle when present.
_CAFILE = next((p for p in (os.environ.get("SSL_CERT_FILE"), "/etc/ssl/cert.pem") if p and os.path.exists(p)), None)
TLS = ssl.create_default_context(cafile=_CAFILE)

csv.field_size_limit(10**9)


def cache_path(address: str) -> Path:
    return CACHE / (hashlib.sha256(address.encode()).hexdigest()[:24] + ".txt")


def get(url: str, headers: dict, tries: int = 3) -> bytes | None:
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **headers})
            with urllib.request.urlopen(req, timeout=30, context=TLS) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (404, 410, 451, 422):
                return None
            if e.code in (403, 429):
                time.sleep(30 * (attempt + 1))
        except (urllib.error.URLError, TimeoutError):
            time.sleep(2 * (attempt + 1))
    return None


def fetch(job: dict, token: str) -> dict | None:
    path = cache_path(job["address"])
    if path.exists():
        return {**job, "file": path.name, "cached": True}
    if job["kind"] == "raw":
        data = get(job["address"], {})
    else:
        body = get(job["address"], {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json"})
        data = None
        if body:
            blob = json.loads(body)
            if blob.get("encoding") == "base64":
                data = base64.b64decode(blob["content"])
    if not data or len(data) > 400_000:
        return None
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return None
    path.write_text(text, encoding="utf-8")
    return {**job, "file": path.name, "cached": False}


def java_jobs(limit: int, rng: random.Random) -> list[dict]:
    rows = json.load(open(RAW / "manysstubs4j" / "sstubsLarge"))
    jobs = []
    for r in rows:
        if r["bugType"] == "SWAP_ARGUMENTS" and r["bugFilePath"].endswith(".java"):
            owner, _, repo = r["projectName"].partition(".")
            jobs.append({"lang": "java", "role": "bug", "project": r["projectName"],
                         "path": r["bugFilePath"], "line": r["bugLineNum"],
                         "before": r["sourceBeforeFix"], "after": r["sourceAfterFix"],
                         "kind": "raw",
                         "address": f"https://raw.githubusercontent.com/{owner}/{repo}/{r['fixCommitParentSHA1']}/{r['bugFilePath']}"})
    others = [r for r in rows if r["bugType"] != "SWAP_ARGUMENTS" and r["bugFilePath"].endswith(".java")]
    rng.shuffle(others)
    seen, per, corpus = set(), {}, 0
    for r in others:
        if corpus >= limit:
            break
        key = (r["projectName"], r["bugFilePath"])
        if key in seen or per.get(r["projectName"], 0) >= PER_PROJECT:
            continue
        seen.add(key)
        per[r["projectName"]] = per.get(r["projectName"], 0) + 1
        corpus += 1
        owner, _, repo = r["projectName"].partition(".")
        jobs.append({"lang": "java", "role": "corpus", "project": r["projectName"], "path": r["bugFilePath"],
                     "kind": "raw",
                     "address": f"https://raw.githubusercontent.com/{owner}/{repo}/{r['fixCommitSHA1']}/{r['bugFilePath']}"})
    return jobs


def python_jobs(limit: int, rng: random.Random) -> list[dict]:
    rows = list(csv.DictReader(open(RAW / "pysstubs" / "pysstubs.csv")))
    jobs = []
    for r in rows:
        if r["sstub_pattern"] == "Same Function Swap Args":
            jobs.append({"lang": "python", "role": "bug", "project": r["project_name"],
                         "path": r["file_before_woc_sha"][:12] + ".py", "line": int(r["line_changed"] or 0),
                         "before": r["line_before"], "after": r["line_after"], "kind": "api",
                         "address": f"https://api.github.com/repos/{r['project_name']}/git/blobs/{r['file_before_woc_sha']}"})
    others = [r for r in rows if r["sstub_pattern"] != "Same Function Swap Args"]
    rng.shuffle(others)
    seen, per, count = set(), {}, 0
    for r in others:
        if count >= limit:
            break
        key = r["file_after_woc_sha"]
        if key in seen or per.get(r["project_name"], 0) >= PER_PROJECT:
            continue
        seen.add(key)
        per[r["project_name"]] = per.get(r["project_name"], 0) + 1
        count += 1
        jobs.append({"lang": "python", "role": "corpus", "project": r["project_name"],
                     "path": key[:12] + ".py", "kind": "api",
                     "address": f"https://api.github.com/repos/{r['project_name']}/git/blobs/{key}"})
    return jobs


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--java", type=int, default=2500, help="corpus files from ManySStuBs4J")
    ap.add_argument("--python", type=int, default=2500, help="corpus files from PySStuBs")
    args = ap.parse_args()
    CACHE.mkdir(parents=True, exist_ok=True)
    rng = random.Random(SEED)
    jobs = java_jobs(args.java, rng) + python_jobs(args.python, rng)
    token = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True).stdout.strip()
    if not token:
        sys.exit("Python blobs need a GitHub login: run `gh auth login` first.")
    done, failed = [], 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        for i, result in enumerate(pool.map(lambda j: fetch(j, token), jobs)):
            if result:
                result.pop("address")
                done.append(result)
            else:
                failed += 1
            if i % 250 == 0:
                print(f"{i}/{len(jobs)} fetched, {failed} unavailable", flush=True)
    with open(INDEX, "w") as f:
        for row in done:
            f.write(json.dumps(row) + "\n")
    print(f"Done: {len(done)} files ({failed} unavailable). Index: {INDEX}")


if __name__ == "__main__":
    main()
