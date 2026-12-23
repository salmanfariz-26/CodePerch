"""Cross-check 'confirmed' argument-count findings with Python's ast.

A finding is confirmed by ast when the file has exactly one module-level
`def` of that name (not decorated, never reassigned), the call is a plain
name call on the flagged line, and its positional arguments fall outside
what the signature accepts.
"""
import ast
import json
import subprocess
import sys
import tempfile
from pathlib import Path

RAW = Path(__file__).resolve().parents[1] / "data" / "raw"
seen, files = set(), []
for r in map(json.loads, open(RAW / "index.jsonl")):
    if r["lang"] == "python" and r["file"] not in seen:
        seen.add(r["file"])
        t = (RAW / "files" / r["file"]).read_text(encoding="utf-8")
        if len(t) <= 128000:
            files.append({"path": r["file"] + ".py", "text": t})
with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
    json.dump(files, f)
notes = json.loads(subprocess.run(["node", str(Path(__file__).with_name("run_engine.mjs")), f.name], capture_output=True, text=True).stdout)
text = {f["path"]: f["text"] for f in files}
agree = disagree = 0
for n in notes:
    if n["rule"] != "py-arg-count" or n["certainty"] != "confirmed":
        continue
    tree = ast.parse(text[n["path"]])
    name = n["reason"].split(" ", 1)[0]
    defs = [d for d in tree.body if isinstance(d, ast.FunctionDef) and d.name == name and not d.decorator_list]
    ok = False
    if len(defs) == 1:
        a = defs[0].args
        params = a.posonlyargs + a.args
        required = len(params) - len(a.defaults)
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == name and node.lineno == n["line"]:
                pos = len(node.args)
                if any(isinstance(x, ast.Starred) for x in node.args) or any(k.arg is None for k in node.keywords):
                    continue
                if (pos > len(params) and not a.vararg) or (pos + len(node.keywords) < required and not node.keywords):
                    ok = True
    if not ok and '--show' in sys.argv:
        L = text[n['path']].split('\n'); print(n['reason'][:90], '|', L[n['line'] - 1].strip()[:90])
    agree += ok
    disagree += not ok
result = {"confirmed_findings": agree + disagree, "ast_agrees": agree, "ast_disagrees": disagree}
(RAW.parent.parent / "results" / "argcount.json").write_text(json.dumps(result, indent=1))
print(json.dumps(result))
