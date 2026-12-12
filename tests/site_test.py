"""Browser tests for the website, in live mode (with stand-ins for Supabase and
Paystack) and in demo mode. Run from the repository root:

    pip install playwright && playwright install chromium
    python tests/site_test.py
"""
import asyncio
import json
import os
import shutil
import subprocess
import sys
import time

from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "..", "web")
PORT = 8765
BASE = f"http://127.0.0.1:{PORT}/"
MOCK_SB = open(os.path.join(HERE, "mock-supabase.js")).read()
MOCK_PS = open(os.path.join(HERE, "mock-paystack.js")).read()
LIVE_CFG = 'window.TSC_CONFIG={supabaseUrl:"https://mock.supabase.co",supabaseKey:"sb_publishable_test",testMode:true};'
DEMO_CFG = 'window.TSC_CONFIG={supabaseUrl:"",supabaseKey:"",testMode:true};'
CHROME = shutil.which("google-chrome") or None
PACK = os.environ.get("TSC_PACK", "/home/claude/pack/TSC_Data_Analysis_Course_Pack.zip")
PACK_FILES = len(json.load(open(os.path.join(os.path.dirname(PACK), "manifest.json")))["files"]) if os.path.exists(PACK) else 0

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok)))
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"\n     {detail}"))


async def new_page(browser, cfg, width=1300, mobile=False, supabase_lib="mock"):
    ctx = await browser.new_context(viewport={"width": width, "height": 860}, is_mobile=mobile, has_touch=mobile)
    page = await ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e) + " @ " + (e.stack or "")[:300]))
    await page.route("**/config.js", lambda r: r.fulfill(body=cfg, content_type="application/javascript"))
    if supabase_lib == "mock":
        await page.route("**/vendor/supabase-js.js", lambda r: r.fulfill(body=MOCK_SB, content_type="application/javascript"))
    elif supabase_lib == "blocked":
        await page.route("**/vendor/supabase-js.js", lambda r: r.abort())
    await page.route("https://js.paystack.co/**", lambda r: r.fulfill(body=MOCK_PS, content_type="application/javascript"))
    await page.route("https://fonts.googleapis.com/**", lambda r: r.abort())
    await page.route("https://fonts.gstatic.com/**", lambda r: r.abort())
    return page, errors


async def go(page, h, wait=450):
    await page.evaluate(f"location.hash='{h}'")
    await page.wait_for_timeout(wait)


async def text(page, sel):
    loc = page.locator(sel).first
    return (await loc.inner_text()) if await loc.count() else ""


async def db(page):
    return await page.evaluate("JSON.parse(sessionStorage.getItem('tsc-mock-db'))")


async def logout(page):
    await page.evaluate("document.getElementById('logout') && document.getElementById('logout').click()")
    await page.wait_for_timeout(400)


async def live_tests(browser):
    page, errors = await new_page(browser, LIVE_CFG)
    await page.goto(BASE + "#home")
    await page.wait_for_timeout(700)
    check("live: the site talks to the configured Supabase project", (await page.evaluate("window.__mockClientArgs"))[0] == "https://mock.supabase.co")
    footer = await text(page, "footer")
    check("live: no demo wording in the footer", "Prototype" not in footer and "Reset example data" not in footer, footer[-120:])

    # Courses that are not open show no price and offer the waitlist
    await go(page, "catalog")
    ml_card = await text(page, "article.ccard:has(a[href='#course-ml'])")
    check("waitlist: a closed course shows no price", "₦" not in ml_card and "waitlist" in ml_card.lower(), ml_card)
    da_card = await text(page, "article.ccard:has(a[href='#course-da'])")
    check("catalog: Data Analysis shows its price and length", "₦100,000" in da_card and "8 weeks" in da_card, da_card)
    await go(page, "course-da")
    check("course page: Data Analysis shows the real class days", "Mondays to Wednesdays" in await text(page, "main"))
    await go(page, "course-ml")
    check("course page: a closed course says it is not open", "Opening soon" in await text(page, "aside.side") and "₦" not in await text(page, "aside.side"))
    await page.click("#enrol-course")
    await page.wait_for_timeout(300)
    check("waitlist: the button opens the waitlist form", (await page.evaluate("location.hash")) == "#waitlist-ml")
    await page.click("#wl-submit")
    await page.wait_for_timeout(250)
    check("waitlist: an empty form is refused", await page.locator(".lform .ferr").count() >= 3)
    await page.fill("#wl-name", "Halima Usman")
    await page.fill("#wl-email", "Halima@example.com")
    await page.fill("#wl-phone", "08037778888")
    await page.click("#wl-submit")
    await page.wait_for_timeout(500)
    check("waitlist: joining shows a thank-you and the email note", "You are on the list" in await text(page, ".lform") and "sent a confirmation" in await text(page, ".lform"))
    check("waitlist: the thank-you buttons are readable", await page.evaluate("getComputedStyle(document.querySelector('.lform a.btn')).color !== getComputedStyle(document.querySelector('.lform a.btn')).backgroundColor"))
    d = await db(page)
    check("waitlist: the details are saved", any(w["email"] == "halima@example.com" and w["course_id"] == "ml" for w in d["waitlist"]), d["waitlist"])
    await page.evaluate("location.hash='course-ml'")
    await page.wait_for_timeout(300)
    await page.click("#enrol-course")
    await page.wait_for_timeout(300)
    await page.fill("#wl-name", "Halima Usman")
    await page.fill("#wl-email", "halima@example.com")
    await page.fill("#wl-phone", "08037778888")
    await page.click("#wl-submit")
    await page.wait_for_timeout(500)
    check("waitlist: joining twice is fine and saves one row", "You are on the list" in await text(page, ".lform") and len((await db(page))["waitlist"]) == 1)
    await go(page, "enrol")
    check("enroll: closed courses are not offered", await page.locator(".enopt[data-id=ml]").count() == 0 and await page.locator(".enopt[data-id=da]").count() == 1)

    # A new visitor enrolls and pays
    await go(page, "enrol")
    await page.click(".enopt[data-id=da]")
    await page.click("#en-next")
    await page.wait_for_timeout(200)
    await page.click("#en-continue")
    await page.wait_for_timeout(200)
    check("enroll: empty details are refused with messages", await page.locator(".enform .ferr").count() >= 4)
    await page.fill("#en-name", "Musa Ibrahim")
    await page.fill("#en-email", "musa@example.com")
    await page.fill("#en-phone", "08031112222")
    await page.select_option("#en-who", "Worker")
    await page.fill("#login-pass", "short")
    await page.click("#en-continue")
    await page.wait_for_timeout(250)
    check("enroll: a short password is refused", "8 characters" in await text(page, ".enform"))
    await page.fill("#login-pass", "secret123")
    await page.click("#en-continue")
    await page.wait_for_timeout(600)
    check("enroll: account created, payment step shown", (await text(page, ".enmain h2")) == "Review and pay", await text(page, ".enmain"))
    check("enroll: the price shown comes from the database", "₦100,000" in await text(page, "#en-pay"))
    check("enroll: the test mode note shows", "Test mode" in await text(page, ".enmain"))
    await page.click("#en-pay")
    await page.wait_for_selector(".endone h2", timeout=8000)
    check("pay: success shows the enrolled screen", "You are enrolled" in await text(page, ".endone h2"))
    d = await db(page)
    pays = [p for p in d["payments"] if p["email"] == "musa@example.com"]
    check("pay: the payment is recorded as paid", len(pays) == 1 and pays[0]["status"] == "paid", pays)
    check("pay: the enrollment is created", any(e["course_id"] == "da" for e in d["enrollments"]))
    await page.click("#en-dash")
    await page.wait_for_timeout(400)
    check("dashboard: greets the student by first name", "Welcome, Musa" in await text(page, "main h1"))
    check("dashboard: shows the paid course", "Data Analysis" in await text(page, "main"))
    check("dashboard: student tabs only", await page.locator("#tabs a").all_inner_texts() == ["Dashboard", "My courses", "My account"])

    # The same course cannot be bought twice
    await go(page, "enrol")
    await page.click(".enopt[data-id=da]")
    await page.click("#en-next")
    await page.wait_for_timeout(250)
    check("enroll: an enrolled course is not sold again", "already enrolled" in await text(page, ".enmain h2"))

    # Closing the window, then a transfer that clears later
    await page.click("[data-act=en-back]")
    await page.click(".enopt[data-id=ux]")
    await page.click("#en-next")
    await page.wait_for_timeout(250)
    await page.click("#en-continue")
    await page.wait_for_timeout(250)
    await page.evaluate("window.__PAYSTACK_MODE='cancel'")
    await page.click("#en-pay")
    await page.wait_for_selector("#pay-check", timeout=8000)
    check("pay: closing the window explains what to do", "closed" in await text(page, "#pay-state"))
    ref = await page.get_attribute("#pay-check", "data-id")
    await page.evaluate(f"window.__MOCKDB.paystack['{ref}']='success';window.__mockSave()")
    # The page also re-checks by itself for a few seconds, so either path may confirm first.
    try:
        await page.click("#pay-check", timeout=2500)
    except Exception:
        pass
    await page.wait_for_selector(".endone h2", timeout=8000)
    check("pay: 'Check again' confirms a payment that cleared later", "You are enrolled" in await text(page, ".endone h2"))
    check("pay: the enrolled screen says it is opening the course", "Taking you to your course" in await text(page, ".endone"))
    await page.wait_for_timeout(4600)
    check("pay: the course opens by itself after payment", (await page.evaluate("location.hash")).startswith("#learn-"), await page.evaluate("location.hash"))

    # A declined payment
    await page.evaluate("window.__PAYSTACK_MODE='error'")
    await go(page, "dashboard")
    await go(page, "enrol")
    await page.click(".enopt[data-id=dv]")
    await page.click("#en-next")
    await page.wait_for_timeout(250)
    await page.click("#en-continue")
    await page.wait_for_timeout(250)
    await page.click("#en-pay")
    await page.wait_for_selector("#pay-error", timeout=8000)
    check("pay: a payment window error is shown", "declined" in await text(page, "#pay-error"))
    await page.evaluate("window.__PAYSTACK_MODE='success'")

    # Account page
    await go(page, "account")
    await page.fill("input[name=full_name]", "Musa B. Ibrahim")
    await page.click("#profile-save")
    await page.wait_for_timeout(400)
    d = await db(page)
    check("account: the student can change their name", any(p["full_name"] == "Musa B. Ibrahim" for p in d["profiles"]))
    check("account: payments are listed", await page.locator("main table tbody tr").count() >= 3)

    # Log out and back in
    await logout(page)
    check("logout: back to the home page", (await page.evaluate("location.hash")) == "#home")
    await go(page, "login")
    await page.fill("#login-email", "musa@example.com")
    await page.fill("#login-pass", "wrong-password")
    await page.click("#login-submit")
    await page.wait_for_timeout(400)
    check("login: a wrong password is refused", "do not match" in await text(page, ".lform"))
    await page.fill("#login-pass", "secret123")
    await page.click("#login-submit")
    await page.wait_for_timeout(500)
    check("login: the student lands on the dashboard", (await page.evaluate("location.hash")) == "#dashboard")

    # Forgot password
    await logout(page)
    await go(page, "login")
    await page.click("#forgot-link")
    await page.fill("#login-email", "musa@example.com")
    await page.click("#forgot-submit")
    await page.wait_for_timeout(400)
    d = await db(page)
    check("login: a reset link is requested", any(c[0] == "reset" and c[1] == "musa@example.com" for c in d["calls"]))

    # A visitor whose email already has an account
    await go(page, "enrol")
    await page.click(".enopt[data-id=dv]")
    await page.click("#en-next")
    await page.wait_for_timeout(250)
    await page.fill("#en-name", "Musa Ibrahim")
    await page.fill("#en-email", "musa@example.com")
    await page.fill("#en-phone", "08031112222")
    await page.select_option("#en-who", "Worker")
    await page.fill("#login-pass", "another123")
    await page.click("#en-continue")
    await page.wait_for_timeout(500)
    check("enroll: an existing email is sent to log in", "already have an account" in await text(page, ".enform"))

    # Sign-up page
    await go(page, "signup")
    await page.click("#signup-submit")
    await page.wait_for_timeout(250)
    check("sign-up: empty form is refused", await page.locator(".lform .ferr").count() >= 4)
    await page.fill("#su-name", "Ngozi Eze")
    await page.fill("#su-email", "ngozi@example.com")
    await page.fill("#su-phone", "08035556666")
    await page.select_option("#su-who", "Student")
    await page.fill("#login-pass", "secret123")
    await page.click("#signup-submit")
    await page.wait_for_timeout(600)
    check("sign-up: new account lands on the dashboard", "not enrolled" in await text(page, "main"))
    await logout(page)

    # Super admin
    await go(page, "staff-login")
    await page.fill("#login-email", "sam@tsc.test")
    await page.fill("#login-pass", "password123")
    await page.click("#login-submit")
    await page.wait_for_timeout(900)
    tabs = await page.locator("#tabs a").all_inner_texts()
    check("super admin: sees all staff tabs", tabs == ["Overview", "Payments", "Coupons", "Students", "Content", "Waitlist", "Courses", "Admins", "My account"], tabs)
    ov = await text(page, "main")
    check("super admin: overview counts students and fees", "2" in ov and "₦200,000" in ov, ov[:300])
    await go(page, "teach-payments", 700)
    check("super admin: payments list", await page.locator("main table tbody tr").count() >= 3)
    await page.click("[data-act=r-pay-filter][data-id=paid]")
    await page.wait_for_timeout(200)
    check("super admin: payments filter", await page.locator("main table tbody tr").count() == 2)
    await go(page, "teach-students", 700)
    check("super admin: students list", await page.locator("main table tbody tr").count() == 2)
    check("super admin: the Add a student form shows", await page.locator("form[data-form=r-add-student]").count() == 1)
    async with page.expect_download() as dl:
        await page.click("#csv-btn")
    download = await dl.value
    check("super admin: students download as CSV", download.suggested_filename == "tsc-students.csv")
    await go(page, "teach-courses", 700)
    form = page.locator("form[data-form=r-course][data-id=da]")
    await form.locator("input[name=fee]").fill("120000")
    await form.locator("button").click()
    await page.wait_for_timeout(500)
    d = await db(page)
    check("super admin: a fee change is saved", [c for c in d["courses"] if c["id"] == "da"][0]["fee_naira"] == 120000)
    await go(page, "enrol")
    check("super admin: the new fee shows on the enroll page", "₦120,000" in await text(page, ".enopt[data-id=da]"))
    await go(page, "teach-admins", 700)
    await page.fill("form[data-form=r-staff] input[name=email]", "ada@tsc.test")
    await page.check("form[data-form=r-staff] input[value=da]")
    await page.click("form[data-form=r-staff] button.btn.wide")
    await page.wait_for_timeout(600)
    check("super admin: can make someone an admin for a course", "Ada Obi" in await text(page, "main"))
    await page.fill("form[data-form=r-staff] input[name=email]", "nobody@example.com")
    await page.click("form[data-form=r-staff] button.btn.wide")
    await page.wait_for_timeout(400)
    check("super admin: unknown emails are explained", "No account uses that email" in await text(page, "#toast"))
    # Course content: import the course pack
    await go(page, "teach-content", 800)
    check("content: the import box shows", await page.locator("#r-pack").count() == 1)
    await page.set_input_files("#r-pack", PACK)
    await page.wait_for_function("document.querySelector('main') && /Done\\./.test(document.querySelector('main').innerText)", timeout=60000)
    d = await db(page)
    check("content: 25 sessions imported", len(d["lessons"]) == 25, len(d["lessons"]))
    check("content: every file uploaded", len(d["objects"]) == len(d["lesson_files"]) == PACK_FILES, (len(d["objects"]), len(d["lesson_files"])))
    check("content: session notes and answers saved", len(d["lesson_content"]) == 25 and len(d["lesson_answers"]) == 25)
    await page.set_input_files("#r-pack", PACK)
    await page.wait_for_function("document.querySelector('main') && /Done\\./.test(document.querySelector('main').innerText)", timeout=60000)
    d = await db(page)
    check("content: importing again makes no copies", len(d["lessons"]) == 25 and len(d["lesson_files"]) == PACK_FILES)
    check("content: sessions are listed", await page.locator(".srow").count() == 25)
    await page.locator(".srow").nth(4).locator("[data-act=r-ls-more]").click()
    await page.wait_for_timeout(300)
    await page.locator(".spanel [data-act=r-up-open]").click()
    await page.wait_for_timeout(200)
    await page.set_input_files("form[data-form=r-upload] input[name=file]", {"name": "S4 slides.pptx", "mimeType": "application/octet-stream", "buffer": b"pptx-bytes"})
    await page.fill("form[data-form=r-upload] input[name=title]", "Slides for session 4")
    await page.click("form[data-form=r-upload] button.btn:not(.line)")
    await page.wait_for_timeout(700)
    d = await db(page)
    added = [f for f in d["lesson_files"] if f["title"] == "Slides for session 4"]
    check("content: staff can add a file to one session", len(added) == 1 and added[0]["path"].startswith("da/2026-12/s04/"), added)

    # Open session 1 and release its answers; change times
    await go(page, "teach-content", 800)
    d = await db(page)
    check("content: after import only 'Before you start' is open", [l["num"] for l in d["lessons"] if l.get("is_open")] == [0], [l["num"] for l in d["lessons"] if l.get("is_open")])
    s1 = [l for l in d["lessons"] if l["num"] == 1][0]["id"]
    await page.click(f"[data-act=r-ls-open][data-id='{s1}']")
    await page.wait_for_timeout(500)
    await page.click(f"[data-act=r-ls-ans][data-id='{s1}']")
    await page.wait_for_timeout(500)
    d = await db(page)
    l1 = [l for l in d["lessons"] if l["num"] == 1][0]
    check("content: staff can open a session and release its answers", l1["is_open"] and l1["answers_open"], l1)
    await page.fill("form[data-form=r-time-all] input[name=time]", "2:00 pm to 4:00 pm")
    await page.click("form[data-form=r-time-all] button")
    await page.wait_for_timeout(500)
    d = await db(page)
    check("content: one click sets the time on every session", all(l["class_time"] == "2:00 pm to 4:00 pm" for l in d["lessons"] if l["num"] > 0))
    s2 = [l for l in d["lessons"] if l["num"] == 2][0]["id"]
    await page.click(f"[data-act=r-ls-more][data-id='{s2}']")
    await page.wait_for_timeout(300)
    await page.fill("form[data-form=r-ls-edit] input[name=date]", "2026-12-17")
    await page.fill("form[data-form=r-ls-edit] input[name=time]", "3:00 pm to 5:00 pm")
    await page.click("form[data-form=r-ls-edit] button")
    await page.wait_for_timeout(500)
    d = await db(page)
    l2 = [l for l in d["lessons"] if l["num"] == 2][0]
    check("content: staff can move one session's date and time", l2["class_date"] == "2026-12-17" and l2["class_time"] == "3:00 pm to 5:00 pm", l2)
    s1 = [l for l in d["lessons"] if l["num"] == 1][0]["id"]
    await page.click(f"[data-act=r-ls-more][data-id='{s1}']")
    await page.wait_for_timeout(300)
    await page.fill(f"form[data-form=r-ls-rec][data-id='{s1}'] input[name=url]", "not a link")
    await page.click(f"form[data-form=r-ls-rec][data-id='{s1}'] button")
    await page.wait_for_timeout(300)
    check("recording: a bad link is refused", "https://" in await text(page, "#toast"))
    await page.fill(f"form[data-form=r-ls-rec][data-id='{s1}'] input[name=url]", "https://drive.google.com/file/d/19JBCvdp-a3Ze0EEWALwQKTNONgf91R7e/view?usp=sharing")
    await page.click(f"form[data-form=r-ls-rec][data-id='{s1}'] button")
    await page.wait_for_timeout(500)
    d = await db(page)
    check("recording: staff can add a recording link", [l for l in d["lessons"] if l["num"] == 1][0].get("recording_url", "").startswith("https://drive.google.com/"))
    await page.set_input_files("#r-pack", PACK)
    await page.wait_for_function("document.querySelector('main') && /Done\\./.test(document.querySelector('main').innerText)", timeout=60000)
    d = await db(page)
    l1 = [l for l in d["lessons"] if l["num"] == 1][0]; l2 = [l for l in d["lessons"] if l["num"] == 2][0]
    check("content: importing again keeps opened sessions and changed dates", l1["is_open"] and l2["class_date"] == "2026-12-17", (l1, l2))

    # Add a student who paid directly
    await go(page, "teach-students", 700)
    await page.fill("form[data-form=r-add-student] input[name=full_name]", "Zainab Abdulrashid")
    await page.fill("form[data-form=r-add-student] input[name=email]", "zainab@example.com")
    await page.fill("form[data-form=r-add-student] input[name=phone]", "08039990000")
    await page.click("form[data-form=r-add-student] button")
    await page.wait_for_timeout(700)
    res = await text(page, ".addres")
    check("add student: a new account gets a temporary password", "Temporary password" in res and "zainab@example.com" in res, res)
    d = await db(page)
    check("add student: the student is enrolled with an offline payment", any(e["course_id"] == "da" for e in d["enrollments"] if e["user_id"] == [p for p in d["profiles"] if p["email"] == "zainab@example.com"][0]["id"]) and any(p["channel"] == "offline" for p in d["payments"]))

    # Waitlist page
    await go(page, "teach-waitlist", 700)
    check("waitlist page: shows who is waiting", "Halima Usman" in await text(page, "main table"))
    async with page.expect_download() as dl:
        await page.click("[data-act=r-wait-csv]")
    check("waitlist page: downloads as CSV", (await dl.value).suggested_filename == "tsc-waitlist.csv")
    await logout(page)

    # The student sees their classes
    await go(page, "login")
    await page.fill("#login-email", "musa@example.com")
    await page.fill("#login-pass", "secret123")
    await page.click("#login-submit")
    await page.wait_for_timeout(900)
    check("classes: the dashboard shows the next class", "Next class" in await text(page, "main"))
    await go(page, "learn-da", 800)
    rows = await page.locator(".scard").count() + await page.locator(".startcard").count()
    locked = await page.locator(".scard.locked").count()
    check("classes: all 25 sessions listed", rows == 25, rows)
    check("classes: only the sessions the tutor opened can be clicked", locked == 23, locked)
    check("classes: the class page shows the next class card", await page.locator(".nextcard").count() == 1)
    await go(page, "learn-da-1", 800)
    s1 = await text(page, "main")
    check("recording: the student watches it on the session page", await page.locator(".recframe iframe[src*='drive.google.com/file/d/19JBCvdp-a3Ze0EEWALwQKTNONgf91R7e/preview']").count() == 1)
    check("classes: session 1 opens on the overview tab with the story", "Arewa Mart" in s1 and await page.locator(".ltabs [aria-selected=true]").inner_text() == "Overview", s1[:300])
    await page.click(".ltabs [data-id=lab]")
    await page.wait_for_timeout(200)
    check("classes: the Lab tab shows the steps", "Lab: step by step" in await text(page, "main"))
    await page.click(".ltabs [data-id=files]")
    await page.wait_for_timeout(200)
    check("classes: the Files tab lists the files", "Practice guide" in await text(page, "main"))
    await page.click(".ltabs [data-id=answers]")
    await page.wait_for_timeout(200)
    s1 = await text(page, "main")
    check("classes: session 1 answers show once released", "Check your numbers" in s1 and "84,041,850" in s1)
    await page.click(".ltabs [data-id=files]")
    await page.wait_for_timeout(200)
    await page.locator("main [data-act=r-dl]").first.click()
    await page.wait_for_timeout(400)
    d = await db(page)
    check("classes: a file downloads through a private link", any(c[0] == "signed" for c in d["calls"]))
    # The viewer opens a spreadsheet as a table and closes with Escape
    await page.locator("main .lfile:has(.t-c) [data-act=r-view], main .lfile:has(.t-x) [data-act=r-view]").first.click()
    await page.wait_for_selector(".fview .fvgrid, .fview .fvmsg", timeout=8000)
    await page.wait_for_timeout(1500)
    check("viewer: a spreadsheet opens as a table", await page.locator(".fview .fvgrid table").count() == 1, await text(page, ".fview"))
    check("viewer: has a Download button", await page.locator("#fv-dl").count() == 1)
    await page.keyboard.press("Escape")
    await page.wait_for_timeout(200)
    check("viewer: Escape closes it", await page.locator(".fview").count() == 0)
    last = max(l["num"] for l in d["lessons"])
    await go(page, f"learn-da-{last}", 800)
    check("classes: a session the tutor has not opened stays closed", "not open yet" in await text(page, "main"))
    await go(page, "learn-da-0", 800)
    check("classes: the start page opens on the welcome tab", await page.locator(".ltabs [aria-selected=true]").inner_text() == "Welcome")
    await page.click(".ltabs [data-id=setup]")
    await page.wait_for_timeout(200)
    setup_ok = "Set up before your first class" in await text(page, "main")
    await page.click(".ltabs [data-id=cheats]")
    await page.wait_for_timeout(200)
    check("classes: the start page has setup and cheat sheets", setup_ok and "XLOOKUP" in await text(page, "main"))
    await logout(page)

    # Course admin
    await go(page, "staff-login")
    await page.fill("#login-email", "ada@tsc.test")
    await page.fill("#login-pass", "password123")
    await page.click("#login-submit")
    await page.wait_for_timeout(900)
    tabs = await page.locator("#tabs a").all_inner_texts()
    check("admin: no Payments or Admins tab", tabs == ["Overview", "Coupons", "Students", "Content", "Waitlist", "Courses", "My account"], tabs)
    await go(page, "teach-students", 700)
    rows = await page.locator("main table tbody tr").all_inner_texts()
    check("admin: sees only students on their course", len(rows) == 2 and all("Data Analysis" in r for r in rows), rows)
    await go(page, "teach-courses", 700)
    check("admin: sees only their course, read only", await page.locator("main .row").count() == 1 and await page.locator("form[data-form=r-course]").count() == 0)
    await go(page, "teach-admins", 500)
    check("admin: the Admins page is not reachable", (await page.evaluate("location.hash")) != "#teach-admins" or "Overview" in await text(page, "main h1"))
    await logout(page)

    # A logged-out visitor opening a portal page is asked to log in
    await page.goto(BASE + "#dashboard")
    await page.wait_for_timeout(800)
    check("routing: a portal page asks logged-out visitors to log in", "Log in to your account" in await text(page, ".lform"))
    check("live: no script errors", not errors, errors)
    await page.context.close()

    # Phone layout in live mode
    page, errors = await new_page(browser, LIVE_CFG, width=390, mobile=True)
    await page.goto(BASE + "#login")
    await page.wait_for_timeout(600)
    await page.fill("#login-email", "sam@tsc.test")
    await page.fill("#login-pass", "password123")
    await page.click("#login-submit")
    await page.wait_for_timeout(900)
    over = []
    for h in ["teach-overview", "teach-payments", "teach-coupons", "teach-students", "teach-content", "teach-waitlist", "teach-courses", "teach-admins", "account", "learn-da", "learn-da-1", "learn-da-0"]:
        await go(page, h, 700)
        w = await page.evaluate("document.documentElement.scrollWidth-innerWidth")
        if w > 0:
            over.append((h, w))
    check("phone: staff pages fit the screen", not over, over)
    check("phone: no script errors", not errors, errors)
    await page.context.close()


async def coupon_tests(browser):
    page, errors = await new_page(browser, LIVE_CFG)
    await page.goto(BASE + "#staff-login")
    await page.wait_for_timeout(700)
    await page.fill("#login-email", "sam@tsc.test")
    await page.fill("#login-pass", "password123")
    await page.click("#login-submit")
    await page.wait_for_timeout(900)
    await go(page, "teach-coupons", 700)
    check("coupons: the staff page opens", "Make a coupon" in await text(page, "main"))
    await page.click("[data-act=r-cp-gen]")
    gen = await page.input_value("#cpn-code")
    check("coupons: Generate fills a code", gen.startswith("TSC-") and len(gen) == 10, gen)
    await page.fill("#cpn-code", "half-da")
    await page.select_option("select[name=course]", "da")
    await page.click("[data-act=r-cp-pct][data-id='50']")
    await page.fill("input[name=max]", "1")
    await page.fill("input[name=note]", "Test half price")
    await page.click("#cpn-save")
    await page.wait_for_timeout(600)
    check("coupons: a typed code is saved in capitals", "HALF-DA" in await text(page, "#cp-made"), await text(page, "main"))
    await page.click("[data-act=r-cp-gen]")
    free = await page.input_value("#cpn-code")
    await page.click("[data-act=r-cp-pct][data-id='100']")
    await page.click("#cpn-save")
    await page.wait_for_timeout(600)
    await page.fill("#cpn-code", "HALF-DA")
    await page.click("#cpn-save")
    await page.wait_for_timeout(500)
    d = await db(page)
    check("coupons: two saved, duplicate refused", sorted(c["code"] for c in d["coupons"]) == sorted(["HALF-DA", free]), d["coupons"])
    hd = [c for c in d["coupons"] if c["code"] == "HALF-DA"][0]
    check("coupons: course, percent, limit and end date are stored", hd["course_id"] == "da" and hd["percent_off"] == 50 and hd["max_uses"] == 1 and hd["expires_at"].endswith("T23:59:59+01:00"), hd)
    check("coupons: both listed as active", (await page.locator(".cpitem .pill.good").count()) == 2)
    await logout(page)

    # A student uses the coupons
    await go(page, "login")
    await page.fill("#login-email", "ada@tsc.test")
    await page.fill("#login-pass", "password123")
    await page.click("#login-submit")
    await page.wait_for_timeout(700)
    await go(page, "enrol")
    await page.click(".enopt[data-id=da]")
    await page.click("#en-next")
    await page.wait_for_timeout(250)
    await page.click("#en-continue")
    await page.wait_for_timeout(400)
    await page.click("#cp-open")
    await page.fill("#cp-code", "nope-123")
    await page.click("#cp-apply")
    await page.wait_for_timeout(400)
    check("enroll coupon: a wrong code shows an error", "not valid" in await text(page, ".cpform"), await text(page, ".enmain"))
    await page.fill("#cp-code", "half-da")
    await page.click("#cp-apply")
    await page.wait_for_timeout(400)
    check("enroll coupon: 50% halves the pay button", "₦50,000" in await text(page, "#en-pay"), await text(page, "#en-pay"))
    sm = await text(page, ".ensum")
    check("enroll coupon: the summary shows the discount and new total", "HALF-DA" in sm and "₦50,000" in sm, sm)
    await page.click("[data-act=r-cp-remove]")
    await page.wait_for_timeout(200)
    check("enroll coupon: removing it restores the full fee", "₦100,000" in await text(page, "#en-pay"))
    await page.click("#cp-open")
    await page.fill("#cp-code", free)
    await page.click("#cp-apply")
    await page.wait_for_timeout(400)
    check("enroll coupon: a 100% coupon offers to enroll free", (await text(page, "#en-pay")).strip() == "Enroll free" and "Free" in await text(page, ".entotal"))
    check("enroll coupon: no Paystack box when free", "Paystack" not in await text(page, ".enmain"))
    await page.click("#en-pay")
    await page.wait_for_timeout(700)
    check("enroll coupon: free enrollment done", "coupon covers the full fee" in await text(page, ".enmain"), await text(page, ".enmain"))
    d = await db(page)
    pay = [p for p in d["payments"] if p.get("coupon_code") == free]
    check("enroll coupon: a ₦0 paid payment and a coupon use are saved",
          len(pay) == 1 and pay[0]["amount_kobo"] == 0 and pay[0]["status"] == "paid" and any(r["code"] == free and r["user_id"] == "u-ada" for r in d["coupon_redemptions"]), pay)
    check("enroll coupon: Ada is enrolled in Data Analysis", any(e["user_id"] == "u-ada" and e["course_id"] == "da" and e["status"] == "active" for e in d["enrollments"]))
    await page.wait_for_timeout(4200)
    check("enroll coupon: the course opens by itself", (await page.evaluate("location.hash")) == "#learn-da")
    await logout(page)

    # Staff see who used it
    await go(page, "staff-login")
    await page.fill("#login-email", "sam@tsc.test")
    await page.fill("#login-pass", "password123")
    await page.click("#login-submit")
    await page.wait_for_timeout(900)
    await go(page, "teach-coupons", 700)
    item = page.locator(".cpitem", has_text=free)
    check("coupons: the list counts the use", "Used 1" in await item.inner_text())
    await item.locator("[data-act=r-cp-who]").click()
    await page.wait_for_timeout(300)
    check("coupons: Who used it shows the learner", "Ada Obi" in await item.inner_text())
    await page.locator(".cpitem", has_text="HALF-DA").locator("[data-act=r-cp-toggle]").click()
    await page.wait_for_timeout(500)
    check("coupons: a coupon can be turned off", "Turned off" in await page.locator(".cpitem", has_text="HALF-DA").inner_text())
    await go(page, "teach-payments", 700)
    check("payments: the coupon shows on the payment", free in await text(page, "main table"))

    # Email a coupon, then the invite link fills it in
    await go(page, "teach-coupons", 700)
    await page.locator(".cpitem", has_text="HALF-DA").locator("[data-act=r-cp-toggle]").click()
    await page.wait_for_timeout(500)
    half = page.locator(".cpitem", has_text="HALF-DA")
    await half.locator("[data-act=r-cp-mail]").click()
    await page.wait_for_timeout(200)
    await page.fill("#cpm-emails", "abdul@example.com\nzainab@example.com, abdul@example.com")
    await page.fill("textarea[name=message]", "See you in class.")
    await page.click("#cpm-send")
    await page.wait_for_timeout(600)
    d = await db(page)
    mails = [c for c in d["calls"] if c[0] == "coupon-mail"]
    check("coupon email: each address gets one email", sorted(c[1] for c in mails) == ["abdul@example.com", "zainab@example.com"] and mails[0][3] == "See you in class.", mails)
    check("coupon email: the list shows who was emailed", "abdul@example.com" in await half.inner_text() and "not used yet" in await half.inner_text())
    await page.screenshot(path="/tmp/cp_mail.png", full_page=True)
    await logout(page)
    await page.goto(BASE + "?coupon=half-da&course=da#enrol")
    await page.wait_for_timeout(900)
    check("invite link: the course is chosen and the details step shows", "Data Analysis" in await text(page, ".ensum") and "Your details" in await text(page, ".enmain") and "coupon=" not in await page.evaluate("location.search"), await text(page, ".enmain"))
    await page.fill("#en-name", "Abdul Rasheed")
    await page.fill("#en-email", "abdul@example.com")
    await page.fill("#en-phone", "08035556666")
    await page.select_option("#en-who", "Worker")
    await page.fill("#login-pass", "secret123")
    await page.click("#en-continue")
    await page.wait_for_timeout(1200)
    check("invite link: the coupon is applied by itself on the payment step", "₦50,000" in await text(page, "#en-pay") and "HALF-DA" in await text(page, ".cpon"), await text(page, ".enmain"))
    check("invite link: the saved invite is cleared once used", await page.evaluate("localStorage.getItem('tsc-invite')") is None)
    await page.screenshot(path="/tmp/cp_payments.png")
    await go(page, "teach-coupons", 700)
    await page.screenshot(path="/tmp/cp_staff.png", full_page=True)
    # Someone already enrolled opens an invite link on a phone
    await logout(page)
    await page.set_viewport_size({"width": 390, "height": 860})
    await page.goto(BASE + "?coupon=" + free + "&course=da#login")
    await page.wait_for_timeout(800)
    await page.fill("#login-email", "ada@tsc.test")
    await page.fill("#login-pass", "password123")
    await page.click("#login-submit")
    await page.wait_for_timeout(1000)
    main = await text(page, ".enmain")
    check("already enrolled: clear message with Open my course", "already enrolled" in main and await page.locator("#en-open").count() == 1, main)
    check("already enrolled: summary does not ask for money", "Total to pay" not in await text(page, ".ensum") and "Enrolled" in await text(page, ".ensum"))
    check("already enrolled: fits the phone screen", await page.evaluate("document.documentElement.scrollWidth-innerWidth") <= 0)
    await page.screenshot(path="/tmp/enrolled_phone.png")
    await page.click("header.top a.brand")
    await page.wait_for_timeout(500)
    check("header logo goes to the home page", (await page.evaluate("location.hash")) == "#home")
    check("coupons: no script errors", not errors, errors)
    await page.context.close()


async def offline_tests(browser):
    page, errors = await new_page(browser, LIVE_CFG, supabase_lib="blocked")
    await page.goto(BASE + "#home")
    await page.wait_for_timeout(600)
    for h in ["login", "enrol", "staff-login"]:
        await go(page, h)
        body = await text(page, "main")
        check(f"offline: #{h} explains the portal could not load (no demo data)", "could not load" in body and "Demo" not in body, body[:160])
    check("offline: the footer has no demo wording", "Prototype" not in await text(page, "footer"))
    await page.context.close()


async def demo_tests(browser):
    page, errors = await new_page(browser, DEMO_CFG, supabase_lib="real")
    await page.goto(BASE + "#home")
    await page.wait_for_timeout(600)
    check("demo: footer says it is a prototype", "Prototype" in await text(page, "footer"))
    await go(page, "login")
    check("demo: login page shows the demo note", "Demo" in await text(page, ".lform"))
    await page.click("#login-submit")
    await page.wait_for_timeout(500)
    check("demo: demo login opens the example dashboard", "Aisha" in await text(page, "main"))
    check("demo: no script errors", not errors, errors)
    await page.context.close()


async def main():
    server = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1", "--directory", WEB],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.2)
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"]) if CHROME else await p.chromium.launch()
            await live_tests(browser)
            await coupon_tests(browser)
            await offline_tests(browser)
            await demo_tests(browser)
            await browser.close()
    finally:
        server.terminate()
    failed = [n for n, ok in results if not ok]
    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)


asyncio.run(main())
