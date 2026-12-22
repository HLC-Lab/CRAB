"""The package version has one source: crab.__version__, read by pyproject and the contract."""

import re
from importlib.metadata import version

import crab
from crab.cli import contract


def test_installed_metadata_matches_the_source_version() -> None:
    assert version("crab-hpc") == crab.__version__


def test_the_source_version_has_no_line_suffix() -> None:
    """Wrappers tags and pins are built from it; the line lives in `crab.release_line`."""
    assert re.fullmatch(r"\d+\.\d+\.\d+", crab.__version__)


def test_crab_info_reports_the_source_version() -> None:
    assert contract.gather_info()["crab_version"] == crab.__version__
