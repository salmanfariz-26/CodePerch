"""The Python feature code must match docs/pairs.js; training depends on it."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pipeline"))
import names  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
PARITY = ROOT / "ml" / "data" / "parity.json"


def test_tokens_and_aliases():
    assert names.tokens("this.maxRetryCount") == ["maximum", "retry", "count"]
    assert names.tokens("HTTPServerError") == ["http", "server", "error"]
    assert names.tokens("box.w") == ["box", "width"]
    assert names.arg_name("self.items()") == "items"
    assert names.arg_name('"text"') == ""


def test_feature_shape_and_swap_direction():
    direct = names.features("width", "height", "width", "height", 2)
    crossed = names.features("width", "height", "height", "width", 2)
    assert len(direct) == names.N_FEATURES == len(names.FEATURE_NAMES)
    assert crossed[9] > 0 > direct[9]  # tok cross-direct


@pytest.mark.skipif(not PARITY.exists(), reason="parity vectors are written by train_models.py")
def test_python_and_javascript_agree():
    rows = json.loads(PARITY.read_text())
    script = ("require('./docs/pairs.js');const v=require('./ml/data/parity.json');"
              "process.stdout.write(JSON.stringify(v.map(r=>PerchPairs.features(r.p,r.q,r.x,r.y,r.arity))))")
    js = json.loads(subprocess.run(["node", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True).stdout)
    for row, theirs in zip(rows, js):
        ours = names.features(row["p"], row["q"], row["x"], row["y"], row["arity"])
        assert ours == pytest.approx(theirs, abs=1e-9), row
        assert ours == pytest.approx(row["f"], abs=1e-6), row
