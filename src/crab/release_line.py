"""Which release line this code is, kept apart from the version number.

`crab.__version__` is plain `X.Y.Z` on every line: wrappers tags and pins are built from it.
"""

from __future__ import annotations

import crab

# Empty on develop; the sbatchman line sets "sbatchman". Shown and recorded, never computed with.
RELEASE_LINE = ""


def display_version() -> str:
    """The version as a person reads it: `X.Y.Z`, plus `+<line>` when the line has a name."""
    return f"{crab.__version__}+{RELEASE_LINE}" if RELEASE_LINE else crab.__version__
