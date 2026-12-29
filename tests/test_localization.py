"""All editor text is data. Localization cannot alter an edit or a saved decision."""
import csv
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch

from contrast_studio.clients import editor_document
from contrast_studio.media import engine
from contrast_studio.timeline import keyframes
from contrast_studio.workspace import localization as loc
from contrast_studio.workspace import passport
from contrast_studio.review import quality_control as qc
from contrast_studio.workspace import settings


class Localization(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        data = patch.object(engine, "DATA", Path(directory.name))
        data.start()
        self.addCleanup(data.stop)
        self.custom = engine.DATA / "locales" / "strings.csv"
        self.custom.parent.mkdir()

    def test_builtin_columns_and_placeholders(self):
        columns, diagnostics = loc.tables()
        self.assertEqual(diagnostics, [])
        self.assertTrue({"en", "ru"} <= columns.keys())
        self.assertEqual(columns["en"].keys(), columns["ru"].keys())
        for code, translations in columns.items():
            for key, text in translations.items():
                self.assertIn(key, columns["en"])
                self.assertCountEqual(loc.PLACEHOLDER.findall(columns["en"][key]), loc.PLACEHOLDER.findall(text),
                                      f"{code} / {key}")
        for file in (engine.ROOT / "web").glob("*.js"):
            keys = re.findall(r"""\btr\(["']([a-zA-Z0-9._-]+)["']\s*[,)]""", file.read_text(encoding="utf-8"))
            self.assertFalse(set(keys) - columns["en"].keys(), file.name)
        template = (engine.ROOT / "web" / "report.html").read_text(encoding="utf-8")
        for code in columns:
            rendered = loc.page(template, code).decode()
            self.assertFalse(loc.TOKEN.search(rendered))
            self.assertIn(f'lang="{code}"', rendered)

    def test_custom_language_without_code_or_script_injection(self):
        with self.custom.open("w", newline="", encoding="utf-8-sig") as out:
            csv.writer(out).writerows([["key", "qaa"], ["language.name", "Français"],
                                       ["language.flag", "FR"], ["studio.project", '<Projet & "1">']])
        settings.update({"language": "qaa"})
        self.assertEqual(loc.locale(), "qaa")
        self.assertEqual(loc.languages()["qaa"]["name"], "Français")
        self.assertEqual(loc.page("{{studio.project}}"), b"&lt;Projet &amp; &quot;1&quot;&gt;")
        self.assertEqual(loc.dictionary("qaa")["studio.frame"], "Frame")
        self.custom.write_text("key,en,en\n", encoding="utf-8")
        self.assertEqual(loc.locale(), "en")
        self.assertTrue(loc.tables()[1])

    def test_document_startup_is_atomic_and_preferences_cannot_inject_scripts(self):
        value = '</script></body><script>alert("bad")</script>'
        settings.update({"ui": {"draft": value}})
        template = (engine.ROOT / "web" / "report.html").read_text(encoding="utf-8")
        expected = editor_document.SCRIPT.findall(template)
        for code in ("en", "ru"):
            settings.update({"language": code})
            data, nonce = editor_document.render()
            page = data.decode("utf-8")
            self.assertNotIn(value, page)
            self.assertNotIn('defer src="', page)
            self.assertNotIn('rel="stylesheet"', page)
            self.assertNotIn("browser-check.js", page)
            self.assertEqual(page.count(f'<script nonce="{nonce}">'), len(expected))
            self.assertEqual(re.findall(r"//# sourceURL=/([a-z0-9-]+\.js)", page), expected)
            self.assertEqual(page.count("<style data-source="), len(editor_document.STYLE.findall(template)))
            raw = page.split('type="application/json">', 1)[1].split("</script>", 1)[0]
            options = json.loads(raw)
            self.assertEqual(options["preferences"]["draft"], value)
            self.assertEqual(options["language"], code)
            self.assertNotEqual(editor_document.render()[1], nonce)

    def test_custom_placeholder_mismatch_falls_back_only_for_that_key(self):
        self.custom.write_text(
            "key,qaa\nlanguage.name,Example\nservice.markers_total,Marks {qty}\n"
            "service.frames_read,{expected} total and {count} read\n", encoding="utf-8")
        words = loc.dictionary("qaa")
        self.assertEqual(words["service.markers_total"], loc.dictionary("en")["service.markers_total"])
        self.assertEqual(words["service.frames_read"], "{expected} total and {count} read")
        self.assertIn("service.markers_total", loc.tables()[1][0])

    def test_translates_system_operations_without_translating_user_content(self):
        title = "Add marker / Color"
        data: dict = dict(slots={}, effect_schema=dict(types={}, easing={}), decisions=[
            dict(id="1", kind="decision", title=title, markerIds=["id"], note="Transform"),
            dict(id="2", kind="decision", title=title, outcome="accepted"),
            dict(id="3", kind="decision", title="Transform", batch="demo",
                 operations=["Transform, frames 3, keys 2"]),
            dict(id="4", kind="operation", title="Undo / " + title, action="undo", related="2")])
        translated = loc.presentation(data, "ru")["decisions"]
        self.assertEqual(translated[0]["note"], "Transform")
        self.assertNotEqual(translated[0]["title"], title)
        self.assertTrue(translated[0]["title"].endswith(" / Color"))
        self.assertEqual(translated[1]["title"], title)
        self.assertEqual(translated[2]["title"], "Transform")
        self.assertNotIn("Transform", translated[2]["operations"][0])
        self.assertTrue(translated[3]["title"].endswith(title))
        self.assertEqual(data["decisions"][0]["title"], title)
        self.assertNotIn("Destination", loc.message("Destination occupied at frame 2. Choose a free track.", "ru"))

    def test_engine_keeps_ids_and_content(self):
        summary = dict(timelineReady=False, next="Run technical analysis on the entire sequence")
        original: dict = dict(effect_schema=dict(types=keyframes.EFFECTS, easing=keyframes.EASING),
                        passportSchema=dict(fields=passport.FIELDS, sources=passport.SOURCES),
                        methods=qc.METHODS, grades=qc.GRADES, labels=qc.TOPICS, statuses=qc.STATUSES,
                        readiness=summary, decisions=[dict(title="Edit", note="Green")], name="Motion")
        before = json.dumps(original)
        view = loc.presentation(original, "ru")
        self.assertEqual(json.dumps(original), before)
        self.assertEqual(view["name"], "Motion")
        self.assertEqual(view["decisions"], original["decisions"])
        self.assertNotEqual(view["readiness"]["next"], original["readiness"]["next"])
        for section in view["methods"].values():
            for item in section.values():
                self.assertIn(item[1], qc.KINDS)
        for name, effect in view["effect_schema"]["types"].items():
            for i, field in enumerate(effect["fields"]):
                source = keyframes.EFFECTS[name]["fields"][i]
                self.assertEqual(field[1:], source[1:])
                self.assertNotEqual(field[0], source[0])
        self.assertIn("42", loc.message("Enter an output frame between 1 and 42", "ru"))
        self.assertNotIn("Enter", loc.message("Enter an output frame between 1 and 42", "ru"))
