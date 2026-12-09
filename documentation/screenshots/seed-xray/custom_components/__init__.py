"""The small integrations of the X-ray home.

A package, so linters do not take its zha for the zha library Spook imports.
One that extends its path, so the custom_components of Spook stays found too.
"""

from pkgutil import extend_path

__path__ = extend_path(__path__, __name__)
