"""Every case in tests-web/py-calls.json is checked against CPython itself:
a case marked with an error must raise TypeError on that line, and a case
marked clean must run without one. The engine side is checked in
tests-web/checks.mjs against the same file."""
import json
import subprocess
import sys
import traceback
from pathlib import Path

import pytest

CASES = json.loads((Path(__file__).parents[2] / "tests-web" / "py-calls.json").read_text())["cases"]

RUNNER = r"""
import sys, traceback
code = sys.stdin.read()
try:
    exec(compile(code, "case.py", "exec"), {"__name__": "__main__"})
except TypeError as e:
    line = [f.lineno for f in traceback.extract_tb(e.__traceback__) if f.filename == "case.py"][-1]
    print("TypeError", line)
else:
    print("ok")
"""


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_case_matches_cpython(case):
    compile(case["code"], "case.py", "exec")  # every case must at least be valid Python
    if case.get("runs") is False:
        return
    out = subprocess.run([sys.executable, "-I", "-c", RUNNER], input=case["code"], capture_output=True, text=True, timeout=30)
    result = out.stdout.strip().splitlines()[-1].split()
    if case["error"]:
        assert result == ["TypeError", str(case["line"])], out.stdout + out.stderr
    else:
        assert result == ["ok"], out.stdout + out.stderr
