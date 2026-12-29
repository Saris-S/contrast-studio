"""An editable UTF-8 table. Fixed keys stay independent of locale and content."""
import csv
from functools import lru_cache
import html
import json
from pathlib import Path
import re

from contrast_studio.media import engine as e
from contrast_studio.workspace import settings

BUILTIN = e.ROOT / "locales" / "strings.csv"
PLACEHOLDER = re.compile(r"\{([a-zA-Z0-9_]+)\}")
TOKEN = re.compile(r"\{\{([a-zA-Z0-9._-]+)\}\}")
CODE = re.compile(r"[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*")


def _version(path):
    if not path.is_file():
        return None
    status = path.stat()
    return path, status.st_mtime_ns, status.st_size


@lru_cache(maxsize=3)
def _load(builtin, custom):
    result = {}
    diagnostics = []
    for version in (builtin, custom):
        if not version:
            continue
        path = version[0]
        try:
            with path.open(encoding="utf-8-sig", newline="") as stream:
                rows = csv.DictReader(stream)
                header = rows.fieldnames or []
                if not header or header[0] != "key" or len(set(header)) != len(header):
                    raise ValueError("Check the first column and duplicate column names")
                codes = header[1:]
                if not codes or any(not CODE.fullmatch(code) for code in codes):
                    raise ValueError("Invalid language code")
                additions = {code: {} for code in codes}
                seen = set()
                for row in rows:
                    key = row["key"]
                    if not key:
                        continue
                    if key in seen or not re.fullmatch(r"[a-zA-Z0-9._-]+", key) or None in row:
                        raise ValueError(f"Check row {rows.line_num} for a duplicate key or extra fields")
                    seen.add(key)
                    for code in codes:
                        value = row.get(code)
                        if not value:
                            continue
                        if path != BUILTIN:
                            source = result["en"].get(key)
                            if source is not None and sorted(PLACEHOLDER.findall(value)) != sorted(PLACEHOLDER.findall(source)):
                                diagnostics.append(f"Check placeholders in {code} / {key}")
                                continue
                        additions[code][key] = value
                for code in codes:
                    result.setdefault(code, {}).update(additions[code])
        except (OSError, UnicodeError, csv.Error, ValueError) as err:
            if path == BUILTIN:
                raise
            diagnostics.append(str(err))
    if "en" not in result:
        raise ValueError("English translations are missing")
    return result, diagnostics


def tables():
    return _load(_version(BUILTIN), _version(e.DATA / "locales" / "strings.csv"))


def languages():
    return {code: dict(name=items.get("language.name", code), flag=items.get("language.flag", ""))
            for code, items in tables()[0].items()}


def locale():
    code = settings.configuration()["language"]
    return code if code in languages() else "en"


def dictionary(code):
    rows = tables()[0]
    return {**rows["en"], **rows.get(code, {})}


def page(text, code=None):
    code = code or locale()
    words = dictionary(code)
    words["language.code"] = code
    return TOKEN.sub(lambda match: html.escape(words[match[1]], quote=True), text).encode("utf-8")


def bootstrap(code):
    options = dict(language=code, languages=languages(), words=dictionary(code),
                   diagnostics=tables()[1], preferences=settings.configuration()["ui"])
    # A preference or translation containing a closing tag must remain data inside the HTML.
    return json.dumps(options, ensure_ascii=True, separators=(",", ":")).replace("<", "\\u003c")


@lru_cache(maxsize=12)
def _translations(builtin, custom, code):
    tables_by_code, _ = _load(builtin, custom)
    source = _load(builtin, None)[0]["en"]
    words = {**tables_by_code["en"], **tables_by_code.get(code, {})}
    # These words have different meanings in a command, a channel and a section heading.
    preferred = {"Edit": "timeline.edit", "Blue": "review.blue", "Image": "frame_settings.image"}
    exact = {value: words.get(key, value) for key, value in source.items()}
    for value, key in preferred.items():
        exact[value] = words.get(key, value)
    patterns = []
    for key, value in source.items():
        if not key.startswith("service.") or not PLACEHOLDER.search(value):
            continue
        parts = PLACEHOLDER.split(value)
        regex = "".join(re.escape(piece) if i % 2 == 0 else "(?P<" + piece + ">.+?)"
                        for i, piece in enumerate(parts))
        patterns.append((re.compile(regex, re.DOTALL), words.get(key, value)))
    return exact, patterns


def translator(code=None):
    labels, patterns = _translations(_version(BUILTIN), _version(e.DATA / "locales" / "strings.csv"),
                                     code or locale())

    def format_term(name, value):
        if name in ("effect", "field", "status", "description"):
            return labels.get(value, value)
        if name == "fields":
            return "», «".join(labels.get(v, v) for v in value.split("», «"))
        if name == "method" and value.startswith("threshold"):
            return translate(value)
        return value

    def translate(text):
        if not text:
            return text
        if text in labels:
            return labels[text]
        for pattern, template in patterns:
            match = pattern.fullmatch(text)
            if match:
                fields = match.groupdict()
                return PLACEHOLDER.sub(lambda hit: format_term(hit[1], fields.get(hit[1], hit[0])), template)
        if " / " in text:
            return " / ".join(labels.get(piece, piece) for piece in text.split(" / "))
        if text[:2] in ("TL", "TR", "BL", "BR") and text[2:] in (" X", " Y"):
            return labels.get(text[:2], text[:2]) + text[2:]
        return text

    return translate


def message(text, code=None):
    return translator(code)(text)


def presentation(data, code=None):
    """Translate only UI labels. Content, IDs and the engine's immutable schemas stay untouched."""
    if not isinstance(data, dict):
        return data
    if not any(key in data for key in ("effect_schema", "passportSchema", "methods", "quality",
                                       "readiness", "task", "tasks", "timelineReady")):
        return data
    tr = translator(code)
    result = dict(data)

    def labels(mapping):
        return {key: tr(value) for key, value in mapping.items()}

    if "decisions" in data and "slots" in data:
        # Keep names, hand-written decisions and batch titles literal, even when they match UI text.
        def title(row):
            if row.get("fields"):
                from contrast_studio.workspace.passport import FIELDS
                fields = [tr(FIELDS[key][0]) for key in row["fields"] if key in FIELDS]
                if fields:
                    return tr("Brief") + " / " + ", ".join(fields)
            label = row["title"]
            if row.get("action") in ("undo", "redo"):
                verb, _, suffix = label.partition(" / ")
                return tr(verb) + " / " + by_id.get(row.get("related"), suffix)
            if row.get("batch") and row.get("kind") == "decision" or row.get("outcome"):
                return label
            return tr(label)

        by_id = {}
        events = []
        for row in data["decisions"]:
            by_id[row["id"]] = title(row)
            localized = dict(row, title=by_id[row["id"]])
            if "operations" in row:
                localized["operations"] = [tr(step) for step in row["operations"]]
            events.append(localized)
        result["decisions"] = events
        for key in ("journal", "project_log"):
            result[key] = [dict(row, text=tr(row["text"])) for row in data.get(key, ())]
    if "effect_schema" in data:
        schema = data["effect_schema"]
        types = {kind: dict(effect, title=tr(effect["title"]),
                            fields=[[tr(field[0]), *field[1:]] for field in effect["fields"]])
                 for kind, effect in schema["types"].items()}
        result["effect_schema"] = dict(schema, types=types, easing=labels(schema["easing"]))
    if "passportSchema" in data:
        schema = data["passportSchema"]
        fields = {k: [tr(text) for text in row] for k, row in schema["fields"].items()}
        result["passportSchema"] = dict(schema, fields=fields, sources=labels(schema["sources"]))
    if "methods" in data and "statuses" in data:
        for key in ("statuses", "labels", "grades"):
            result[key] = labels(data[key])
        result["methods"] = {
            tr(section): {key: [tr(item[0]), *item[1:]] for key, item in methods.items()}
            for section, methods in data["methods"].items()
        }
    for key in ("quality", "readiness"):
        if isinstance(data.get(key), dict):
            result[key] = presentation(data[key], code)
    if "timelineReady" in data and "next" in data:
        result["next"] = tr(data["next"])
    if "tasks" in data:
        def job(row):
            return {k: tr(v) if k in ("label", "stage", "error") else v for k, v in row.items()}
        for key in ("task", "last", "interrupted"):
            if data.get(key):
                result[key] = job(data[key])
        result["tasks"] = [job(row) for row in data["tasks"]]
    return result
