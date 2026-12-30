"""Browser regressions with exclusively synthetic in-memory / temporary data."""

import csv
import io
import json
import os
import threading
import unittest
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
KEY = "tydenni_pohyb_v1"
TZ = ZoneInfo("Europe/Prague")
CACHE = "moj-ritam-v4"


def day(steps="", **kwargs):
    return dict(steps=steps, walkRescue=False, exerciseRescue=False,
                gym=False, exercises={}, extras=[]) | kwargs


def week(*days, plan=None):
    return {"days": list(days) + [day() for _ in range(7-len(days))],
            "plan": plan if plan is not None else [[] for _ in range(7)]}


def data(weeks, version=2):
    return {"weeks": weeks, "planVersion": version}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, *_args):
        pass

    def do_GET(self):
        if self.path.startswith("/index.html?fail"):
            self.send_error(404, "synthetic navigation error")
        elif self.path == "/synthetic-ok.txt":
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"synthetic response")
        else:
            super().do_GET()


class RegressionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}/"
        cls.playwright = sync_playwright().start()
        chromium = os.getenv("CHROMIUM_PATH")
        cls.browser = cls.playwright.chromium.launch(
            executable_path=chromium, headless=True, args=["--no-sandbox"])

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self):
        self.context = self.browser.new_context(timezone_id="Europe/Prague",
                                                accept_downloads=True)
        self.page = self.context.new_page()
        self.errors = []
        self.dialogs = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.page.on("dialog", self.accept_dialog)
        self.addCleanup(self.context.close)

    def tearDown(self):
        self.assertEqual(self.errors, [], "Unexpected browser JS errors")

    def accept_dialog(self, dialog):
        self.dialogs.append(dialog.message)
        dialog.accept()

    def clock(self, year, month, date, hour=12, minute=0):
        self.page.clock.set_fixed_time(datetime(year, month, date, hour, minute, tzinfo=TZ))

    def open(self, initial=None, when=(2026, 11, 1)):
        self.clock(*when)
        if initial is not None:
            # Seed only this isolated browser context, once.
            self.context.add_init_script(
                f"""if (!localStorage.getItem({json.dumps(KEY)}))
                localStorage.setItem({json.dumps(KEY)}, {json.dumps(json.dumps(initial))});""")
        self.page.goto(self.url)
        self.page.wait_for_selector("#days .steps-input")

    def storage(self):
        return self.page.evaluate("(key) => JSON.parse(localStorage.getItem(key))", KEY)

    def raw_storage(self):
        return self.page.evaluate("(key) => localStorage.getItem(key)", KEY)

    def current_steps(self):
        return self.page.locator(".steps-input").input_value()

    def text(self, selector):
        return self.page.locator(selector).inner_text()

    def stats(self, mode):
        self.page.locator("#statsBtn").click()
        self.page.locator(f"#stats{mode}Btn").click()

    def settings(self):
        self.page.locator("#settingsBtn").click()

    def export_csv(self, start, end):
        self.page.locator("#csvFrom").fill(start)
        self.page.locator("#csvTo").fill(end)
        with self.page.expect_download() as info:
            self.page.locator("#csvBtn").click()
        self.assertFalse(self.page.locator("#csvExportWarningDialog").is_visible())
        return list(csv.DictReader(io.StringIO(
            info.value.path().read_text(encoding="utf-8-sig")), delimiter=";"))

    def export_json(self):
        with self.page.expect_download() as info:
            self.page.locator("#jsonBtn").click()
        return json.loads(info.value.path().read_text(encoding="utf-8"))["data"]

    def import_json(self, payload):
        count = len(self.dialogs)
        self.page.locator("#importFile").set_input_files({
            "name": "synthetic.json", "mimeType": "application/json",
            "buffer": json.dumps(payload).encode("utf-8")})
        # File read and alert are asynchronous; wait for the confirm and result.
        for _ in range(100):
            if len(self.dialogs) >= count + 2:
                break
            self.page.wait_for_timeout(20)
        self.assertGreaterEqual(len(self.dialogs), count + 2)
        return self.dialogs[-1]

    def test_month_uses_selected_day_and_reopens_correctly(self):
        self.open(data({"2026-10-26": week(day("2000"), day(), day(), day(),
                                         day(), day(), day("1000"))}))
        self.stats("Month")
        self.assertIn("listopad", self.text("#statsMonthLabel").lower())
        self.assertEqual(self.text("#simpleStatsSteps"), "1\u00a0000")
        self.page.locator("#backStats").click()
        self.page.locator("#dayTabs button").first.click()
        self.page.locator("#statsBtn").click()  # Reopen, still in monthly mode.
        self.assertIn("říjen", self.text("#statsMonthLabel").lower())
        self.assertEqual(self.text("#simpleStatsSteps"), "2\u00a0000")
        self.page.locator("#nextStatsMonth").click()
        self.assertIn("listopad", self.text("#statsMonthLabel").lower())

    def test_today_blank_does_not_warn_and_zero_is_exported(self):
        self.open(data({"2026-10-26": week(*[day("100") for _ in range(6)])}))
        self.settings()
        rows = self.export_csv("2026-10-31", "2026-11-01")
        self.assertEqual([r["Kroky"] for r in rows], ["100", ""])
        self.page.locator("#backSettings").click()
        self.page.locator(".steps-input").fill("0")
        self.assertIn("Kroky zapsány", self.text("#status-6"))
        self.settings()
        rows = self.export_csv("2026-11-01", "2026-11-01")
        self.assertEqual(rows[0]["Kroky"], "0")

    def test_missing_past_days_still_warn(self):
        self.open(data({"2026-10-26": week(day("100"))}))
        self.settings()
        self.page.locator("#csvFrom").fill("2026-10-26")
        self.page.locator("#csvTo").fill("2026-11-02")
        self.page.locator("#csvBtn").click()
        self.assertTrue(self.page.locator("#csvExportWarningDialog").is_visible())
        self.assertEqual(self.page.locator("#csvExportWarningList li").count(), 5)
        self.assertNotIn("1. 11.", self.text("#csvExportWarningList"))
        self.page.locator("#csvExportBackBtn").click()

    def test_midnight_same_week_and_stale_input(self):
        self.open(data({"2026-11-02": week(day("123"), day("456"))}),
                  when=(2026, 11, 2, 23, 58))
        self.assertEqual(self.current_steps(), "123")
        self.page.evaluate("window.oldInput = document.querySelector('.steps-input')")
        before = self.raw_storage()
        self.clock(2026, 11, 3, 0, 2)
        self.page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
        self.assertIn("Úterý 3. 11.", self.text("#selectedDayLabel"))
        self.assertEqual(self.current_steps(), "456")
        self.page.evaluate("""oldInput.value = '999';
                         oldInput.dispatchEvent(new Event('input', {bubbles:true}));""")
        self.assertEqual(self.raw_storage(), before)

    def test_midnight_new_week_and_manual_override(self):
        self.open(data({"2026-10-26": week(*[day() for _ in range(6)], day("17")),
                        "2026-11-02": week(day("29"))}),
                  when=(2026, 11, 1, 23, 59))
        self.clock(2026, 11, 2, 0, 1)
        self.page.evaluate("window.dispatchEvent(new Event('pageshow'))")
        self.page.wait_for_function("document.querySelector('#selectedDayLabel').textContent.includes('Pondělí 2. 11.')")
        self.assertEqual(self.current_steps(), "29")
        self.page.locator("#prevWeek").click()
        selected = self.text("#selectedDayLabel")
        self.clock(2026, 11, 3, 0, 1)
        self.page.evaluate("window.dispatchEvent(new Event('focus'))")
        self.assertEqual(self.text("#selectedDayLabel"), selected)
        self.page.locator("#todayBtn").click()
        self.assertIn("Úterý 3. 11.", self.text("#selectedDayLabel"))
        self.clock(2026, 11, 4)
        self.page.evaluate("window.dispatchEvent(new Event('focus'))")
        self.assertIn("Středa 4. 11.", self.text("#selectedDayLabel"))

    def test_manual_steps_reject_invalid_and_allow_zero_and_clear(self):
        self.open(data({"2026-10-26": week(*[day() for _ in range(6)], day("123"))}))
        field = self.page.locator(".steps-input")
        for invalid in ("-1", "1.5", "1e3", "9007199254740992"):
            field.fill(invalid)
            self.assertEqual(self.current_steps(), "123")
            self.assertEqual(self.storage()["weeks"]["2026-10-26"]["days"][6]["steps"], "123")
        # Typing a minus sign into an existing number yields badInput/empty in Chromium.
        field.select_text()
        field.press("-")
        self.assertEqual(self.current_steps(), "123")
        field.fill("0")
        self.assertEqual(self.storage()["weeks"]["2026-10-26"]["days"][6]["steps"], "0")
        field.fill("")
        self.assertEqual(self.storage()["weeks"]["2026-10-26"]["days"][6]["steps"], "")

    def test_all_step_statistics_agree_without_rewriting_legacy_values(self):
        values = ["", "   ", -5, "invalid", None, 0, "1 200"]
        self.open(data({"2026-11-02": week(*[day(x) for x in values])}),
                  when=(2026, 11, 8))
        self.assertEqual(self.current_steps(), "1200")
        self.assertTrue(self.text("#progressNumbers").startswith("1\u00a0200"))
        self.stats("Week")
        self.assertEqual(self.text("#simpleStatsSteps"), "600")
        self.assertIn("2 zapsaných", self.text("#simpleStatsNote"))
        self.page.locator("#statsMonthBtn").click()
        self.assertEqual(self.text("#simpleStatsSteps"), "600")
        self.page.locator("#statsCustomBtn").click()
        self.page.locator("#statsCustomFrom").fill("2026-11-02")
        self.page.locator("#statsCustomTo").fill("2026-11-08")
        self.assertEqual(self.text("#simpleStatsSteps"), "1\u00a0200")
        self.assertEqual(self.text("#simpleStatsExercises"), "600")
        self.assertEqual(self.text("#simpleStatsTotal"), "2 / 7")
        self.page.locator("#backStats").click()
        self.page.locator("#nextWeek").click()
        self.page.locator(".steps-input").fill("8")  # Save entire app.
        self.assertEqual([d["steps"] for d in self.storage()["weeks"]["2026-11-02"]["days"]],
                         values)

    def test_legacy_scap_import_csv_json_and_active_controls(self):
        self.open(when=(2026, 9, 14))
        self.settings()
        # Old-format backup; the old migration-week plan contains retired IDs.
        legacy = {"weeks": {
            "2026-09-14": week(
                day(0, exercises={"scap": True, "kickback": True, "glute": False},
                    extras=["scap", "glute", "scap"]),
                day("200", exercises={"scap": False}),
                plan=[["scap", "kickback", "glute"], ["scap"], [], [], [], [], []])}}
        self.assertEqual(self.import_json({"data": legacy, "theme": "sea"}), "Záloha byla načtena.")
        saved = self.export_json()["weeks"]["2026-09-14"]
        self.assertEqual(saved["days"], legacy["weeks"]["2026-09-14"]["days"])
        self.assertIn("scap", saved["plan"][0])
        self.assertNotIn("Stažení lopatek", self.text(".guide"))
        rows = self.export_csv("2026-09-14", "2026-09-14")
        self.assertEqual(list(rows[0]), [
            "Týden od", "Datum", "Den", "Kroky", "Záchranný den – chůze",
            "Záchranný den – cviky", "Posilovna – silový trénink", "Kliky o stůl",
            "Výpony na špičky", "Jemný břišní zip", "Zvedání kolene",
            "Zakopávání ve stoje", "Unožování ve stoje", "Zanožování ve stoje",
            "Stažení hýždí", "Cviky navíc", "Stažení lopatek (historie)"])
        self.assertEqual(rows[0]["Zanožování ve stoje"], "ANO")
        self.assertEqual(rows[0]["Stažení hýždí"], "NE")
        self.assertEqual(rows[0]["Stažení lopatek (historie)"], "ANO")
        self.assertEqual(rows[0]["Cviky navíc"], "Stažení lopatek | Stažení hýždí | Stažení lopatek")
        self.assertEqual(rows[0]["Kroky"], "0")
        self.page.locator("#backSettings").click()
        self.assertEqual(self.page.locator(".extra-select option[value=scap]").count(), 0)
        self.assertEqual(self.page.locator(".ex-check[data-ex=scap]").count(), 0)
        self.assertEqual(self.page.get_by_text("Historický záznam", exact=True).count(), 2)
        self.assertEqual(self.page.locator(".remove-extra").count(), 1)
        self.page.locator(".extra-select").select_option("kickback")
        self.page.locator(".add-extra").click()
        stored = self.storage()["weeks"]["2026-09-14"]["days"][0]
        self.assertEqual(stored["extras"], ["scap", "glute", "scap", "kickback"])
        self.assertEqual(stored["exercises"], legacy["weeks"]["2026-09-14"]["days"][0]["exercises"])
        self.page.locator("#nextWeek").click()
        self.assertEqual(self.page.locator(".ex-check[data-ex=scap]").count(), 0)
        self.page.locator(".steps-input").fill("42")
        new_week = self.storage()["weeks"]["2026-09-21"]
        self.assertTrue(all("scap" not in p for p in new_week["plan"]))
        self.assertTrue(all("scap" not in d["exercises"] and "scap" not in d["extras"]
                            for d in new_week["days"]))

    def test_imported_extra_ids_are_literal_text_and_roundtrip_without_rewriting(self):
        self.open(when=(2031, 2, 3))
        self.settings()
        marker = '<b data-synthetic-marker>Ukázka & text</b>'
        extras = ["scap", "glute", marker, "legacy-custom", "scap"]
        payload = data({"2031-02-03": week(day("42", extras=extras))})
        self.assertEqual(self.import_json(payload), "Záloha byla načtena.")
        original = self.raw_storage()
        self.assertEqual(self.export_json()["weeks"]["2031-02-03"]["days"][0]["extras"], extras)
        rows = self.export_csv("2031-02-03", "2031-02-03")
        self.assertEqual(rows[0]["Cviky navíc"],
                         "Stažení lopatek | Stažení hýždí | " + marker + " | legacy-custom | Stažení lopatek")
        self.page.locator("#backSettings").click()
        rows = self.page.locator("#extra-list-0 > .checkrow")
        self.assertEqual(rows.count(), len(extras))
        self.assertEqual(rows.nth(2).locator("strong").inner_text(), marker + " · navíc")
        self.assertEqual(self.page.locator("[data-synthetic-marker]").count(), 0)
        self.assertEqual(rows.nth(0).locator("small").inner_text(), "Historický záznam")
        self.assertEqual(rows.nth(4).locator(".remove-extra").count(), 0)
        self.assertEqual(self.raw_storage(), original)
        self.page.reload()
        self.page.wait_for_selector("#extra-list-0 > .checkrow")
        self.assertEqual(self.raw_storage(), original)
        self.assertEqual(rows.nth(2).locator("strong").inner_text(), marker + " · navíc")
        self.assertEqual(self.page.locator("[data-synthetic-marker]").count(), 0)
        rows.nth(2).locator(".remove-extra").click()
        self.assertEqual(self.storage()["weeks"]["2031-02-03"]["days"][0]["extras"],
                         ["scap", "glute", "legacy-custom", "scap"])
        self.assertEqual(rows.count(), 4)

    def test_malformed_extras_import_rejected_and_saved_legacy_values_preserved(self):
        # Only synthetic data in the isolated context. Malformed old entries
        # should remain readable as text without an implicit storage rewrite.
        extras = [{"label": "<b>syntetický</b>", "toString": "not a function"}, 42, None,
                  "constructor", "scap"]
        self.open(data({"2031-02-03": week(day("42", extras=extras))}), when=(2031, 2, 3))
        original = self.raw_storage()
        rows = self.page.locator("#extra-list-0 > .checkrow")
        self.assertEqual(rows.count(), len(extras))
        self.assertIn("<b>syntetický</b>", rows.nth(0).locator("strong").inner_text())
        self.assertEqual(rows.nth(0).locator("b").count(), 0)
        self.assertEqual(rows.nth(3).locator("strong").inner_text(), "constructor · navíc")
        self.assertEqual(self.raw_storage(), original)
        self.settings()
        for malformed in ("legacy-custom", ["glute", {"label": "synthetic"}]):
            candidate = data({"2031-02-03": week(day("99", extras=malformed))})
            self.assertIn("Neplatný seznam cviků navíc", self.import_json(candidate))
            self.assertEqual(self.raw_storage(), original)
            self.assertEqual(self.export_json()["weeks"]["2031-02-03"]["days"][0]["extras"], extras)

    def test_json_import_rollback_on_quota_and_readback_failure(self):
        self.open(data({"2026-10-26": week(day("123"))}))
        self.settings()
        original = self.raw_storage()
        memory = self.export_json()
        candidate = {"weeks": {"2026-09-14": week(day("999"))}}
        # Use explicit function bodies: an assignment expression returning a
        # function can be auto-invoked by Playwright without a Storage receiver.
        self.page.evaluate("""() => {
            window.nativeSet = Storage.prototype.setItem;
            Storage.prototype.setItem = function(k,v) {
              if(k==='tydenni_pohyb_v1') throw new DOMException('full','QuotaExceededError');
              return nativeSet.call(this,k,v);
            };
        }""")
        self.assertIn("nepodařilo", self.import_json(candidate))
        self.assertEqual(self.raw_storage(), original)
        self.assertEqual(self.export_json(), memory)
        self.page.evaluate("() => { Storage.prototype.setItem = nativeSet; }")
        # Simulate a successful set followed by an unverifiable read, then restore.
        self.page.evaluate("""() => {
            window.nativeGet = Storage.prototype.getItem;
            window.failRead = false;
            Storage.prototype.setItem = function(k,v) {
              nativeSet.call(this,k,v);
              if(k==='tydenni_pohyb_v1' && v.includes('999')) window.failRead=true;
            };
            Storage.prototype.getItem = function(k) {
              if(k==='tydenni_pohyb_v1' && window.failRead) {
                window.failRead=false; return 'unverified';
              }
              return nativeGet.call(this,k);
            };
        }""")
        self.assertIn("nepodařilo", self.import_json(candidate))
        self.assertEqual(self.raw_storage(), original)
        self.assertEqual(self.export_json(), memory)
        self.page.evaluate("""() => {
            Storage.prototype.setItem = nativeSet;
            Storage.prototype.getItem = nativeGet;
        }""")
        self.assertEqual(self.import_json(candidate), "Záloha byla načtena.")
        self.assertEqual(self.storage()["weeks"]["2026-09-14"]["days"][0]["steps"], "999")
        self.assertEqual(self.storage()["planVersion"], 2)

    def test_step_goal_transition_unchanged(self):
        self.open(when=(2026, 10, 18))
        self.assertTrue(self.text("#progressNumbers").endswith("46\u00a0200"))
        self.page.locator("#nextWeek").click()
        self.assertTrue(self.text("#progressNumbers").endswith("49\u00a0000"))

    def test_service_worker_never_caches_http_errors(self):
        self.open()
        self.page.wait_for_function("!!navigator.serviceWorker.controller")
        self.assertIn(CACHE, self.page.evaluate("caches.keys()"))
        self.assertEqual(self.page.evaluate("fetch('/synthetic-missing.txt').then(r=>r.status)"), 404)
        self.assertFalse(self.page.evaluate("caches.match('/synthetic-missing.txt').then(Boolean)"))
        self.assertEqual(self.page.evaluate("fetch('/synthetic-ok.txt').then(r=>r.status)"), 200)
        self.page.wait_for_function("caches.match('/synthetic-ok.txt').then(Boolean)")
        status = self.page.goto(self.url + "index.html?fail").status
        self.assertEqual(status, 404)
        cached = self.page.evaluate("caches.match('./index.html').then(r=>r.text())")
        self.assertIn('id="mainView"', cached)
        self.assertNotIn("synthetic navigation error", cached)
        self.context.set_offline(True)
        self.page.goto(self.url + "index.html")
        self.page.wait_for_selector("#days .steps-input")


if __name__ == "__main__":
    unittest.main(verbosity=2)
