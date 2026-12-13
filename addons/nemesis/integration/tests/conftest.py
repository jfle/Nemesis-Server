"""Test setup (pytest-homeassistant-custom-component): from addons/nemesis/integration, run `pytest`."""

import sys
import types
from pathlib import Path

# Home Assistant finds custom integrations in the custom_components package: make nemesis_player, which sits
# next to this folder, one of them.
here = str(Path(__file__).resolve().parents[1])
try:
    import custom_components
except ImportError:
    custom_components = sys.modules["custom_components"] = types.ModuleType("custom_components")
    custom_components.__path__ = []
custom_components.__path__.append(here)
