#!/usr/bin/env python3
"""Say when a change landed in only one of two files that are copies of each other.

    python scripts/check_copies.py                          both files from this checkout
    python scripts/check_copies.py --ref origin/sbatchman   the copy from another branch
    python scripts/check_copies.py --ref REF --warn         print GitHub warnings and exit 0

The `sbatchman` branch keeps its campaign library as a copy of the experiment library, with other
names. A bug in one is a bug in both, so a fix has to land in both. The check compares the two
function by function, after giving the original the copy's names; comments, docstrings and imports do
not count. When the copy is in neither place there is nothing to compare, which is the normal state
of `develop` without `--ref`.

Exit status: 0 the copies agree (or nothing to compare, or `--warn`), 1 they differ, 2 a file or the
git ref cannot be read. Stdlib only.
"""

from __future__ import annotations

import argparse
import ast
import re
import subprocess
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class Pair:
    """Two files that must change together.

    `names` maps the original's identifiers to the copy's, `words` does the same for whole words
    inside strings (messages). `own` lists what is meant to differ or to exist on one side only, by
    its name in the original (`function` or `Class.method`).
    """

    original: str
    copy: str
    names: Mapping[str, str] = field(default_factory=dict)
    words: Mapping[str, str] = field(default_factory=dict)
    own: frozenset[str] = frozenset()


PAIRS = (
    Pair(
        original="src/crab/web/store/library.py",
        copy="src/crab/web/store/campaign_library.py",
        names={
            "LibraryStore": "CampaignLibraryStore",
            "LibraryEntry": "CampaignEntry",
            "config": "spec",
            "experiments_dir": "campaign_library_dir",
        },
        words={"config": "campaign"},
        own=frozenset(
            {
                "migrate_default_library",  # only the experiment library had an older folder
                "LibraryStore.duplicate",  # also renames the use case inside an experiment config
            }
        ),
    ),
)


class _Rename(ast.NodeTransformer):
    """Give a tree the copy's names, in identifiers and in strings."""

    def __init__(self, pair: Pair) -> None:
        self._names = pair.names
        self._words = pair.words

    def generic_visit(self, node: ast.AST) -> ast.AST:
        for attribute in ("id", "attr", "arg", "name"):
            value = getattr(node, attribute, None)
            if isinstance(value, str):
                setattr(node, attribute, self._names.get(value, value))
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            for old, new in self._words.items():
                node.value = re.sub(rf"\b{re.escape(old)}\b", new, node.value)
        return super().generic_visit(node)


def _without_docstring(body: list[ast.stmt]) -> list[ast.stmt]:
    first = body[0] if body else None
    if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
        return body[1:]
    return body


def units(tree: ast.Module) -> dict[str, str]:
    """The comparable pieces of a module: name to a dump of its code.

    A piece is a function, a method (`Class.method`), a class without its methods, or a top-level
    statement such as a constant. Imports are left out.
    """
    found: dict[str, str] = {}

    def add(node: ast.stmt, prefix: str = "") -> None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            node.body = _without_docstring(node.body)
            found[prefix + node.name] = ast.dump(node)
        elif isinstance(node, ast.ClassDef):
            body = _without_docstring(node.body)
            methods = [n for n in body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
            for method in methods:
                add(method, f"{node.name}.")
            node.body = [n for n in body if n not in methods]
            found[node.name] = ast.dump(node)
        elif isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            found[node.targets[0].id] = ast.dump(node)
        elif not isinstance(node, (ast.Import, ast.ImportFrom)):
            found[ast.unparse(node)] = ast.dump(node)

    for node in _without_docstring(tree.body):
        add(node)
    return found


def differences(pair: Pair, original: str, copy: str) -> list[str]:
    """What the two sources do not share, one line each, in the copy's names."""
    left = units(_Rename(pair).visit(ast.parse(original)))
    right = units(ast.parse(copy))
    own = {".".join(pair.names.get(part, part) for part in name.split(".")) for name in pair.own}
    lines = []
    for name in sorted((left.keys() | right.keys()) - own):
        if name not in right:
            lines.append(f"{name}: only in {pair.original}")
        elif name not in left:
            lines.append(f"{name}: only in {pair.copy}")
        elif left[name] != right[name]:
            lines.append(f"{name}: the code differs")
    return lines


def _read_copy(root: Path, path: str, ref: str | None) -> str | None:
    """The copy's source, or None when it does not exist there."""
    if ref is None:
        file = root / path
        return file.read_text() if file.is_file() else None
    git = ["git", "-C", str(root)]
    subprocess.check_output([*git, "rev-parse", "-q", "--verify", f"{ref}^{{commit}}"])
    if not subprocess.check_output([*git, "ls-tree", ref, "--", path]):
        return None
    return subprocess.check_output([*git, "show", f"{ref}:{path}"], text=True)


def main(argv: list[str] | None = None, root: Path = ROOT) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--ref", help="Read the copy from this git ref, not from the checkout.")
    parser.add_argument("--warn", action="store_true", help="Print GitHub warnings and exit 0.")
    args = parser.parse_args(argv)
    differ = False
    for pair in PAIRS:
        try:
            copy = _read_copy(root, pair.copy, args.ref)
            if copy is None:
                print(f"{pair.copy}: not here, nothing to compare")
                continue
            lines = differences(pair, (root / pair.original).read_text(), copy)
        except (OSError, SyntaxError, subprocess.CalledProcessError) as exc:
            print(f"cannot compare {pair.original} with {pair.copy}: {exc}", file=sys.stderr)
            return 2
        if not lines:
            print(f"{pair.original} and {pair.copy} agree")
            continue
        differ = True
        where = f" on {args.ref}" if args.ref else ""
        message = f"{pair.original} and its copy {pair.copy}{where} differ; change both."
        if args.warn:
            print(f"::warning file={pair.original}::{message} " + "; ".join(lines))
        else:
            print("\n  ".join([message, *lines]))
            print("A difference on purpose goes into `own` in scripts/check_copies.py.")
    return 1 if differ and not args.warn else 0


if __name__ == "__main__":
    sys.exit(main())
