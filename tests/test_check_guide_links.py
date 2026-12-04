"""Tests for the checker of the guide's documentation links.

The checker itself needs a checkout of the website, so it runs by hand.
How it reads the anchors of a page needs none, and that is what decides
whether a broken link gets noticed.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from types import ModuleType

ROOT = Path(__file__).parents[1]

PAGE = """\
## Examples

```yaml
## Not a heading, a comment in an example
trigger: state
```

### Good to know

~~~markdown
## Examples
~~~

````text
```
## Still inside the longer fence
```
````

## Examples

```yaml
```not the end of the example
## Still an example
<a id="written-in-an-example"></a>
```

<a id="written-on-the-page"></a>
"""


def _checker() -> ModuleType:
    """Load the checker, which lives in a script rather than a package."""
    path = ROOT / "script" / "check_guide_links.py"
    spec = importlib.util.spec_from_file_location("check_guide_links", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_a_comment_in_an_example_is_no_heading() -> None:
    """Test a hash line in fenced code makes no anchor a link could pass on."""
    anchors = _checker().anchors(PAGE)

    assert "not-a-heading-a-comment-in-an-example" not in anchors
    assert "still-inside-the-longer-fence" not in anchors


def test_a_fence_with_text_after_it_does_not_close_an_example() -> None:
    """Test only a bare fence ends an example, so what follows stays code."""
    assert "still-an-example" not in _checker().anchors(PAGE)


def test_an_anchor_written_in_an_example_is_no_anchor() -> None:
    """Test an anchor in fenced code is left out, and one on the page is kept."""
    anchors = _checker().anchors(PAGE)

    assert "written-in-an-example" not in anchors
    assert "written-on-the-page" in anchors


def test_code_does_not_shift_the_number_of_a_repeated_heading() -> None:
    """Test the second heading of a name is `-1`, whatever the examples hold."""
    anchors = _checker().anchors(PAGE)

    assert anchors >= {"examples", "good-to-know", "examples-1"}
    assert "examples-2" not in anchors
