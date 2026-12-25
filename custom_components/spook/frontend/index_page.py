"""Spook - Your homie. The browser tab icon, in the page Home Assistant serves.

For Safari. WebKit reads the icon links of a page once, while it parses the
page. What a script changes after that, it never looks at: the dashboard
bundle swapping the icon works in Chrome and Firefox, never in Safari. So
the icon has to be in the HTML itself.

Home Assistant renders its page from a template it compiles once and keeps
on its index view. Spook compiles another one from the same file, with its
icon in the links, and puts that in its place. Home Assistant keeps one
rendered page, for the template it rendered it from, so the next page it
serves has the icon. Cleared, or Spook gone, Home Assistant's own goes back.

That is Home Assistant's internals, so this is careful to a fault. It only
goes ahead when everything is exactly as expected, and it hands Home
Assistant a real compiled template, never something that only looks like
one. Anything off, and it leaves Home Assistant's page alone: then Safari
shows Home Assistant's icon, the way it did before. Never a page that does
not load.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Final

import jinja2

from homeassistant.core import callback

from ..const import LOGGER

if TYPE_CHECKING:
    from pathlib import Path

    from homeassistant.core import HomeAssistant

#: The attribute the icon link gets, with the icon Home Assistant had there.
#: The dashboard bundle puts that one back when the icon is cleared while
#: the page is open.
HOME_ASSISTANT_HREF: Final = "data-spook-home-assistant-href"

#: The attribute with the icon Spook served, so the bundle can tell it still
#: shows: something else, like a theme, can write over it before it runs.
SPOOK_HREF: Final = "data-spook-href"

# The name Home Assistant registers its index view under.
_INDEX_RESOURCE: Final = "frontend:index"

# What the icon URL may look like: the way Home Assistant serves an uploaded
# image, with an ID of hex characters. Nothing in it can be read as HTML or
# as part of a template.
_ICON_URL: Final = re.compile(r"/api/image/serve/[0-9a-f]+/[0-9]+x[0-9]+")

# Values to render both templates with, to see they say the same.
_PROBE: Final[dict[str, Any]] = {
    "theme_color": "#03a9f4",
    "extra_modules": frozenset({"/spook/probe.js"}),
    "extra_js_es5": frozenset({"/spook/probe-es5.js"}),
}


def _links(source: str, rel: str) -> list[re.Match[str]]:
    """Return every `<link>` of the page with exactly this `rel`."""
    return list(re.finditer(rf'<link\b(?=[^>]*\srel="{rel}"[\s>/])[^>]*>', source))


def _with_href(link: str, href: str, *, mark: bool = False) -> str | None:
    """Return the link pointing at another icon, or None without an `href`.

    Marked, it says in attributes where it pointed before, and at what.
    """
    if (found := re.search(r'\shref="([^"]*)"', link)) is None:
        return None

    replaced = f' href="{href}"'
    if mark:
        replaced += f' {HOME_ASSISTANT_HREF}="{found.group(1)}" {SPOOK_HREF}="{href}"'
    return link[: found.start()] + replaced + link[found.end() :]


def page_with_icon(source: str, icon: str) -> str | None:
    """Return the source of the page with the icon in it.

    The tab icon, and the icon Safari takes for a home screen or the Dock.
    Without the mask icon: Safari would show Home Assistant's for a pinned
    tab. Returns None for a page that is not the way Spook knows it.
    """
    if not _ICON_URL.fullmatch(icon) or len(tab := _links(source, "icon")) != 1:
        return None

    if (link := _with_href(tab[0].group(), icon, mark=True)) is None:
        return None
    changes = [(tab[0], link)]

    # Nice to have, both. One of each, or Spook leaves them be.
    if len(touch := _links(source, "apple-touch-icon")) == 1 and (
        link := _with_href(touch[0].group(), icon)
    ):
        changes.append((touch[0], link))
    if len(mask := _links(source, "mask-icon")) == 1:
        changes.append((mask[0], ""))

    # From the back, so what comes before stays where it is.
    for match, replacement in sorted(changes, key=lambda change: -change[0].start()):
        source = source[: match.start()] + replacement + source[match.end() :]
    return source


def _read_page() -> str:
    """Read the file Home Assistant compiles its page from.

    The way Home Assistant finds it without a development checkout of the
    frontend, which is the only way Spook goes ahead.
    """
    # Where Home Assistant imports it too: not installed for the tests.
    # pylint: disable-next=import-error,import-outside-toplevel
    import hass_frontend  # noqa: PLC0415

    path: Path = hass_frontend.where() / "index.html"
    return path.read_text(encoding="utf8")


class IndexPage:
    """Spook's icon in Home Assistant's page, or Home Assistant's own."""

    def __init__(
        self, index: Any, home_assistant: jinja2.Template, source: str
    ) -> None:
        """Hold on to the index view, its template, and the file it was from."""
        self._index = index
        self._home_assistant = home_assistant
        self._source = source
        self._shown: tuple[str, jinja2.Template] | None = None

    @callback
    def async_show(self, icon: str | None) -> None:
        """Serve the page with this icon from now on, or with None, without.

        Never raises: whatever goes wrong, Home Assistant's own page is one
        that works, and the manifest and the bundle carry on without this.
        """
        try:
            self._show(icon)
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.warning(
                "Spook could not put its browser tab icon in the page Home "
                "Assistant serves. Safari shows Home Assistant's icon",
                exc_info=True,
            )
            self.async_restore()

    @callback
    def async_restore(self) -> None:
        """Serve Home Assistant's own page again.

        Only when Spook's is still the one in place: one somebody else put
        there after it stays. Never raises.
        """
        shown, self._shown = self._shown, None
        if shown is None:
            return

        try:
            if self._index._template_cache is shown[1]:  # noqa: SLF001 pylint: disable=protected-access
                self._index._template_cache = self._home_assistant  # noqa: SLF001 pylint: disable=protected-access
        # pylint: disable-next=broad-exception-caught
        except Exception:  # noqa: BLE001
            LOGGER.warning(
                "Spook could not put Home Assistant's own page back", exc_info=True
            )

    def _show(self, icon: str | None) -> None:
        """Serve the page with this icon, or Home Assistant's own."""
        if self._shown is not None and self._shown[0] == icon:
            return

        if icon is None or (template := self._template(icon)) is None:
            self.async_restore()
            return

        # Only in place of Home Assistant's, or Spook's own.
        current = self._index._template_cache  # noqa: SLF001 pylint: disable=protected-access
        if current is not self._home_assistant and (
            self._shown is None or current is not self._shown[1]
        ):
            LOGGER.debug("Spook leaves the page alone: another template is in place")
            self._shown = None
            return

        self._index._template_cache = template  # noqa: SLF001 pylint: disable=protected-access
        self._shown = (icon, template)

    def _template(self, icon: str) -> jinja2.Template | None:
        """Return the template of the page with the icon, compiled.

        Rendered once here as well: a template that does not render is not
        one to hand Home Assistant.
        """
        if (source := page_with_icon(self._source, icon)) is None:
            LOGGER.debug("Spook leaves the page alone: its icon links are not as known")
            return None

        template = jinja2.Template(source)
        if f'href="{icon}"' not in template.render(**_PROBE):
            return None
        return template


async def async_setup_index_page(hass: HomeAssistant) -> IndexPage | None:
    """Return what puts Spook's icon in Home Assistant's page.

    None when that is not something Spook can do safely, like with a
    development checkout of the frontend, or a Home Assistant that does its
    page another way than Spook knows. Then Safari shows Home Assistant's
    icon, and every other browser Spook's all the same.
    """
    try:
        return await _async_setup_index_page(hass)
    # Whatever went wrong, Home Assistant's page stays as it is.
    # pylint: disable-next=broad-exception-caught
    except Exception:  # noqa: BLE001
        LOGGER.warning(
            "Spook could not find out how Home Assistant serves its page. Safari "
            "shows Home Assistant's icon in the browser tab",
            exc_info=True,
        )
        return None


async def _async_setup_index_page(hass: HomeAssistant) -> IndexPage | None:
    """Return what puts Spook's icon in Home Assistant's page, if it can."""
    if (
        hass.http is None
        or (index := hass.http.app.router.named_resources().get(_INDEX_RESOURCE))
        is None
    ):
        LOGGER.debug("Spook leaves the page alone: Home Assistant serves none")
        return None

    # What Spook takes for granted of the index view.
    if not (
        hasattr(index, "_template_cache")
        and callable(getattr(index, "get_template", None))
        and getattr(index, "repo_path", True) is None
    ):
        LOGGER.debug("Spook leaves the page alone: not a page it knows how to change")
        return None

    # Home Assistant's own template, the way it reads it for the first page
    # it serves. Then it keeps it, which is what Spook swaps.
    home_assistant = await hass.async_add_executor_job(index.get_template)
    if (
        not isinstance(home_assistant, jinja2.Template)
        or index._template_cache is not home_assistant  # noqa: SLF001 pylint: disable=protected-access
    ):
        LOGGER.debug("Spook leaves the page alone: Home Assistant keeps no template")
        return None

    # The file Spook compiles its own from must be the one Home Assistant
    # compiled its from: rendered, they say the same.
    source = await hass.async_add_executor_job(_read_page)
    if jinja2.Template(source).render(**_PROBE) != home_assistant.render(**_PROBE):
        LOGGER.debug("Spook leaves the page alone: it is not from the file it knows")
        return None

    return IndexPage(index, home_assistant, source)
