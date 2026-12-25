"""Optional Playwright smoke test against an isolated HTTP server or deployed page."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import sys
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=root / "docs"))
Thread(target=server.serve_forever, daemon=True).start()
url = sys.argv[1] if len(sys.argv)>1 else f"http://127.0.0.1:{server.server_port}/"
with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width":1320,"height":930})
    page.set_default_timeout(7000)
    errors = []
    page.on("pageerror", lambda ex: errors.append(str(ex)))
    page.goto(url)
    page.wait_for_selector(".note")
    assert page.locator(".note").count()==7
    assert "shippingLabel(city, country)" in page.inner_text(".patch")
    if len(sys.argv)>2:
        page.screenshot(path=sys.argv[2],full_page=True)
    page.click("#ideas")
    assert page.locator(".note").count()==1
    page.click("#issues")
    page.select_option("#filter",label="ML only")
    assert page.locator(".note").count()==2
    # The cross-file swap shows the definition from the other file.
    page.locator(".note", has_text="cartView.tsx · 7").click()
    assert page.locator(".linked-cap").inner_text().startswith("applyDiscount in src/cart.ts") and "Line 24" in page.locator(".linked-cap").inner_text()
    page.click("#detail .hide > button")
    page.click("text=Hide this one")
    page.click("#restore")
    page.click("#paste")
    page.select_option("#language",value="py")
    page.fill("#code","def report(labels=[]):\n    return sorted(labels)[0]")
    page.click("#run")
    page.wait_for_selector(".note")
    assert page.locator(".note").count()==2
    # A second paste must still get an answer from the worker (v3.3 regression).
    page.click("#paste")
    page.fill("#code","import yaml\ndef load(path)\n    return yaml.load(open(path))")
    page.click("#run")
    page.wait_for_selector("text=Missing colon")
    page.select_option("#filter",label="Confirmed only")
    assert page.locator(".note").count()==1
    page.select_option("#filter",label="All findings")
    # 3.7: TypeScript syntax and control flow come from the syntax tree in the worker.
    page.click("#paste")
    page.select_option("#language",value="tsx")
    page.fill("#code","export function total(xs: number[]): number {\n  let sum = 0\n  for (const x of xs) sum += x\n  return sum\n  console.log(sum)\n}\nexport const Row = (p: {n: number}) => <td>{p.n}</td>\n")
    page.click("#run")
    page.locator(".note", has_text="Unreachable code").first.wait_for()
    assert page.locator(".note", has_text="Syntax error").count()==0
    page.click("#paste")
    page.fill("#code","export function total(xs: number[] {\n  return xs.length\n}\n")
    page.click("#run")
    page.locator(".note", has_text="Syntax error").first.wait_for()
    page.locator(".note", has_text="Syntax error").click()
    assert "TypeScript parser" in page.inner_text("#detail")
    # 3.5.1: the same code twice in one file gives two findings that open and dismiss separately.
    page.click("#paste")
    page.select_option("#language",value="py")
    page.fill("#code","def first(values):\n    return sorted(values)[0]\n\ndef second(values):\n    return sorted(values)[0]\n")
    page.click("#run")
    page.wait_for_selector(".note")
    sorts = page.locator(".note", has_text="Full sort for one item")
    assert sorts.count()==2
    sorts.nth(1).click()
    assert page.inner_text("#detail .path").endswith("Line 5")
    page.click("#detail .hide > button")
    page.click("text=Hide this one")
    assert page.locator(".note", has_text="Full sort for one item").count()==1
    page.locator(".note", has_text="Full sort for one item").click()
    assert page.inner_text("#detail .path").endswith("Line 2")
    page.click("#restore")
    assert page.locator(".note", has_text="Full sort for one item").count()==2
    # Dismissals are kept in this browser across reloads.
    page.goto(url)
    page.wait_for_selector(".note")
    page.click("#detail .hide > button")
    page.click("text=Hide this one")
    assert page.locator(".note").count()==6
    page.reload()
    page.wait_for_selector(".note")
    assert page.locator(".note").count()==6
    page.evaluate("localStorage.clear()")
    # 3.6: feedback re-ranks, hides a rule for this project, never moves pinned findings, and resets.
    page.reload()
    page.wait_for_selector(".note")
    before = page.locator(".note strong").all_inner_texts()
    page.locator(".note", has_text="Silent error handling").click()
    page.click("#detail .verdict.incorrect")
    assert page.get_attribute("#detail .verdict.incorrect","aria-pressed")=="true"
    after = page.locator(".note strong").all_inner_texts()
    assert after[-1]=="Silent error handling" and after[:3]==before[:3], after
    stored = page.evaluate("localStorage.getItem('perch-feedback-v1')")
    assert "cart" not in stored and "catch" not in stored, stored
    page.click("#detail .hide > button")
    page.click("text=Hide this rule in this project")
    assert page.locator(".note", has_text="Silent error handling").count()==0
    page.locator(".note").first.click()
    page.click("#detail .hide > button")
    assert page.is_disabled("text=This rule can\u2019t be hidden")
    page.keyboard.press("Escape")
    page.click("#more")
    page.click("#learn")
    assert "Silent error handling" in page.inner_text("#learned")
    page.click("#forget")
    page.click("#forget")
    page.keyboard.press("Escape")
    assert page.locator(".note strong").all_inner_texts()==before
    # 3.6 review: explanations follow position. Helpful on a lower finding moves others down, never "higher".
    page.evaluate("localStorage.clear()")
    page.reload()
    page.wait_for_selector(".note")
    page.locator(".note", has_text="Full sort for one item").click()
    page.click("#detail .verdict.helpful")
    for i in range(page.locator(".note").count()):
        page.locator(".note").nth(i).click()
        title = page.inner_text("#detail h2")
        note = page.locator("#detail .personal")
        text = note.inner_text() if note.count() else ""
        if title != "Full sort for one item":
            assert "Ranked higher" not in text, (title, text)
    page.locator(".note", has_text="Full sort for one item").click()
    assert "Ranked higher" in page.inner_text("#detail .personal")
    page.evaluate("localStorage.clear()")
    # 3.6 review: workspaces without a lasting identity don't share hidden rules, and are never saved.
    def paste(code):
        page.click("#paste")
        page.select_option("#language",value="py")
        page.fill("#code",code)
        page.click("#run")
        page.wait_for_selector(".note")
    snippet = "def report(labels):\n    return sorted(labels)[0]\n"
    paste(snippet)
    page.locator(".note", has_text="Full sort for one item").click()
    page.click("#detail .hide > button")
    page.click("text=Hide this rule until you close this page")
    assert page.locator(".note", has_text="Full sort for one item").count()==0
    paste(snippet)
    assert page.locator(".note", has_text="Full sort for one item").count()==1
    assert "session:" not in (page.evaluate("localStorage.getItem('perch-feedback-v1')") or "")
    # 3.7 review: a single dismissal belongs to its workspace too. Hiding a finding in one paste must not
    # hide the same finding in the next paste, and session dismissals are never saved.
    paste(snippet)
    page.locator(".note", has_text="Full sort for one item").click()
    page.click("#detail .hide > button")
    page.click("text=Hide this one")
    assert page.locator(".note", has_text="Full sort for one item").count()==0
    paste(snippet)
    assert page.locator(".note", has_text="Full sort for one item").count()==1
    assert "session:" not in (page.evaluate("localStorage.getItem('perch-dismissed-v3')") or "")
    # The demo is a lasting workspace: its hidden rule survives a reload.
    page.click("#more"); page.click("#try")
    page.wait_for_selector(".note")
    page.locator(".note", has_text="Full sort for one item").click()
    page.click("#detail .hide > button")
    page.click("text=Hide this rule in this project")
    page.reload()
    page.wait_for_selector(".note")
    assert page.locator(".note", has_text="Full sort for one item").count()==0
    # Two different folders called src get different ids; the same folder gets the same id again.
    ids = page.evaluate("""async()=>{
      const root=await navigator.storage.getDirectory()
      const a=await (await root.getDirectoryHandle('one',{create:true})).getDirectoryHandle('src',{create:true})
      const b=await (await root.getDirectoryHandle('two',{create:true})).getDirectoryHandle('src',{create:true})
      const out=[await folderId(a),await folderId(b),await folderId(a)]
      await root.removeEntry('one',{recursive:true});await root.removeEntry('two',{recursive:true})
      return out}""")
    assert ids[0]!=ids[1] and ids[0]==ids[2] and ids[0].startswith("folder:") and "src" not in ids[0], ids
    page.evaluate("indexedDB.deleteDatabase('perch-workspaces')")
    page.evaluate("localStorage.clear()")
    page.set_viewport_size({"width":375,"height":812})
    assert page.evaluate("document.body.scrollWidth<=innerWidth")
    page.set_input_files("#upload",[root / "Demo/cart.ts", root / "Demo/cartView.tsx"])
    page.wait_for_selector(".note")
    assert page.locator(".note").count()==5
    page.click("#more")
    page.click("#clear")
    assert page.locator(".note").count()==0
    assert not errors, errors
    # 3.8.1: when the syntax-tree parser can't load, the review still runs and says what was skipped.
    blocked = browser.new_page(viewport={"width":1320,"height":930})
    blocked.route("**/vendor/babel-parser.js", lambda route: route.abort())
    blocked.goto(url)
    blocked.click("#paste")
    blocked.select_option("#language", value="jsx")
    blocked.fill("#code", "export function f(x) {\n  return x === NaN\n}\n")
    blocked.click("#run")
    blocked.wait_for_selector(".note")
    assert blocked.locator(".note", has_text="Comparison with NaN").count()==1
    assert "parser didn't load" in blocked.inner_text("#notice")
    assert not page.is_visible("#notice") or "parser" not in page.inner_text("#notice")
    # 3.8.1: the suggestion shown on the page is the original line corrected, strings intact.
    fixpage = browser.new_page(viewport={"width":1320,"height":930})
    fixpage.goto(url)
    fixpage.click("#paste")
    fixpage.select_option("#language", value="jsx")
    fixpage.fill("#code", 'const n = ["10", "20"].map(parseInt);\n')
    fixpage.click("#run")
    fixpage.wait_for_selector(".note")
    fixpage.locator(".note", has_text="parseInt receives the index").first.click()
    fixpage.wait_for_selector(".patch")
    assert fixpage.inner_text(".patch").strip() == 'const n = ["10", "20"].map(s => parseInt(s, 10));', fixpage.inner_text(".patch")
    browser.close()
    print("Suggested correction from the original line,", end=" ")
    print("Demo, filters, ideas, dismissal, feedback, explanations, workspace identity, TypeScript syntax and control flow, persistence, paste, syntax errors, narrow screen, file selection, clear and a parser that fails to load passed.")
server.shutdown()
