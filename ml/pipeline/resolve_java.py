"""Find the definition file for Java swap bugs that call into another class.

For `new Foo(...)` and `Foo.bar(...)`, the class file is located from the bug
file's import of Foo, or else assumed to sit in the same package directory.
The file is fetched at the same parent commit, so the definition matches the
code the bug was written against. Output rows are appended to the index with
role "definition" and the bug file's address, so build_dataset.py can look up
parameter names there.

    ml/.venv/bin/python ml/pipeline/resolve_java.py
"""
from __future__ import annotations

import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_sources import RAW, cache_path, fetch  # noqa: E402

CALLEE = re.compile(r"(?:new\s+([A-Z][\w$]*)|([A-Z][\w$]*)\.[a-z][\w$]*)\s*\(")


def main() -> None:
    rows = json.load(open(RAW / "manysstubs4j" / "sstubsLarge"))
    jobs = []
    for r in rows:
        if r["bugType"] != "SWAP_ARGUMENTS" or not r["bugFilePath"].endswith(".java"):
            continue
        owner, _, repo = r["projectName"].partition(".")
        bug_address = f"https://raw.githubusercontent.com/{owner}/{repo}/{r['fixCommitParentSHA1']}/{r['bugFilePath']}"
        bug_file = cache_path(bug_address)
        if not bug_file.exists():
            continue
        text = bug_file.read_text(encoding="utf-8")
        package = re.search(r"^\s*package\s+([\w.]+)\s*;", text, re.M)
        directory = r["bugFilePath"].rsplit("/", 1)[0]
        root = directory[: -len(package.group(1).replace(".", "/"))] if package and directory.endswith(package.group(1).replace(".", "/")) else None
        for m in CALLEE.finditer(r["sourceBeforeFix"]):
            cls = m.group(1) or m.group(2)
            imp = re.search(r"^\s*import\s+([\w.]+\." + re.escape(cls) + r")\s*;", text, re.M)
            if imp and root is not None:
                path = root + imp.group(1).replace(".", "/") + ".java"
            elif not imp:
                path = directory + "/" + cls + ".java"
            else:
                continue
            if path == r["bugFilePath"]:
                continue
            jobs.append({"lang": "java", "role": "definition", "project": r["projectName"], "class": cls,
                         "bug_file": bug_file.name, "path": path, "kind": "raw",
                         "address": f"https://raw.githubusercontent.com/{owner}/{repo}/{r['fixCommitParentSHA1']}/{path}"})
    unique = {j["address"] + j["bug_file"]: j for j in jobs}.values()
    found = []
    with ThreadPoolExecutor(max_workers=8) as pool:
        for res in pool.map(lambda j: fetch(j, ""), unique):
            if res:
                res.pop("address")
                found.append(res)
    index = RAW / "definitions.jsonl"
    with open(index, "w") as f:
        for row in found:
            f.write(json.dumps(row) + "\n")
    print(f"{len(found)} of {len(unique)} definition files found -> {index}")


if __name__ == "__main__":
    main()
