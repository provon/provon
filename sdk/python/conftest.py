"""Pytest bootstrap: make the in-tree ``provon`` package importable.

The SDK is designed to be installed (``pip install -e .``), but tests must
also run directly after only installing ``httpx`` and ``pytest``. Adding the
SDK root to ``sys.path`` here covers both ``pytest`` invocation modes.
"""

import sys
from pathlib import Path

SDK_ROOT = Path(__file__).resolve().parent
if str(SDK_ROOT) not in sys.path:
    sys.path.insert(0, str(SDK_ROOT))
