"""Send an entire editor startup in one response, preserving the source order in report.html."""
import re
import secrets

from contrast_studio.media import engine
from contrast_studio.workspace import localization


WEB = engine.ROOT / "web"
SCRIPT = re.compile(r'<script defer src="/([a-z0-9-]+\.js)"></script>')
STYLE = re.compile(r'<link rel="stylesheet" href="/([a-z0-9-]+\.css)">')
CONFIG = '<script id="startupData" type="application/json"></script>'


def render(*, check_script: str | None = None) -> tuple[bytes, str]:
    """Only trusted modules from the source template may execute. Configuration is plain JSON."""
    template = (WEB / "report.html").read_text(encoding="utf-8")
    language = localization.locale()
    nonce = secrets.token_urlsafe(24)
    scripts = SCRIPT.findall(template)
    template = SCRIPT.sub("", template)
    page = localization.page(template, language).decode("utf-8")
    if page.count(CONFIG) != 1 or page.count("</body>") != 1:
        raise ValueError("Check the startup placeholders in report.html")

    def style(match):
        css = (WEB / match[1]).read_text(encoding="utf-8")
        if "</style" in css.lower():
            raise ValueError(f"Unexpected closing tag in {match[1]}")
        return f'<style data-source="{match[1]}">{css}</style>'

    page = STYLE.sub(style, page)
    config = localization.bootstrap(language)
    page = page.replace(CONFIG, CONFIG.replace("</script>", config + "</script>"))
    # Deferred scripts must run after every control exists. Keep separate script boundaries.
    blocks = []
    modules = [(name, (WEB / name).read_text(encoding="utf-8")) for name in scripts]
    if check_script is not None:
        modules.append(("browser-check.js", check_script))
    for name, source in modules:
        if "</script" in source.lower():
            raise ValueError(f"Unexpected closing tag in {name}")
        blocks.append(f'<script nonce="{nonce}">{source}\n//# sourceURL=/{name}\n</script>')
    page = page.replace("</body>", "\n".join(blocks) + "</body>")
    return page.encode("utf-8"), nonce
