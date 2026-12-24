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
    page.click("button[title=Dismiss]")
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
    # 3.5.1: the same code twice in one file gives two findings that open and dismiss separately.
    page.click("#paste")
    page.fill("#code","def first(values):\n    return sorted(values)[0]\n\ndef second(values):\n    return sorted(values)[0]\n")
    page.click("#run")
    page.wait_for_selector(".note")
    sorts = page.locator(".note", has_text="Full sort for one item")
    assert sorts.count()==2
    sorts.nth(1).click()
    assert page.inner_text("#detail .path").endswith("Line 5")
    page.click("button[title=Dismiss]")
    assert page.locator(".note", has_text="Full sort for one item").count()==1
    page.locator(".note", has_text="Full sort for one item").click()
    assert page.inner_text("#detail .path").endswith("Line 2")
    page.click("#restore")
    assert page.locator(".note", has_text="Full sort for one item").count()==2
    # Dismissals are kept in this browser across reloads.
    page.goto(url)
    page.wait_for_selector(".note")
    page.click("button[title=Dismiss]")
    assert page.locator(".note").count()==6
    page.reload()
    page.wait_for_selector(".note")
    assert page.locator(".note").count()==6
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
    browser.close()
    print("Demo, filters, ideas, dismissal, persistence, paste, syntax errors, narrow screen, file selection and clear passed.")
server.shutdown()
