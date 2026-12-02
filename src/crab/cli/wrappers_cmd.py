"""`crab parse`, `crab wrappers list|show|test|new` and `crab receipts set`.

`crab parse` runs a wrapper's parser on saved output through the same checks a real run uses
(core/data/parse.py), so a sample test, SbatchMan's parser and a CRAB run all read an output the
same way. `crab receipts set` records where a binary lives without the interactive wizard.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import shutil
import sys
from contextlib import nullcontext, redirect_stdout
from pathlib import Path
from typing import Any

_RECEIPT_ID = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]*$")


def _fail(message: str, code: int = 2) -> None:
    print(f"crab: {message}", file=sys.stderr)
    sys.exit(code)


def _setting(raw: str) -> tuple[str, Any]:
    """`key=value` from --set; the value is read as JSON when it parses, else kept as text."""
    if "=" not in raw:
        _fail(f"--set expects key=value, got {raw!r}")
    key, value = raw.split("=", 1)
    try:
        return key, json.loads(value)
    except json.JSONDecodeError:
        return key, value


def _read(path: str) -> bytes:
    try:
        with open(path, "rb") as f:
            return f.read()
    except OSError as exc:
        _fail(f"cannot read {path}: {exc.strerror}")
    raise AssertionError("unreachable")


def handle_parse(args: argparse.Namespace) -> None:
    from crab.cli.wrappers_catalog import parse_saved_output
    from crab.core.data.parse import ParseError
    from crab.core.wrapper_paths import (
        missing_wrappers_hint,
        renamed_wrapper_note,
        resolve_wrapper_path,
        wrapper_search_path,
    )

    # The search path first, then the file as typed, relative to the folder `crab parse` runs in.
    path = resolve_wrapper_path(args.wrapper)
    if path is None and os.path.isfile(args.wrapper):
        path = os.path.abspath(args.wrapper)
    if path is None or not os.path.isfile(path):
        searched = (
            "" if os.path.isabs(args.wrapper) else f" (searched {', '.join(wrapper_search_path())})"
        )
        detail = renamed_wrapper_note(args.wrapper) or missing_wrappers_hint()
        _fail(f"wrapper not found: {args.wrapper}{searched}" + (f". {detail}" if detail else ""))

    settings = dict(_setting(raw) for raw in args.set or [])
    stderr = _read(args.stderr) if args.stderr else b""
    run_dir = args.dir or os.path.dirname(args.output) or "."
    try:
        app, parsed = parse_saved_output(
            path, _read(args.output), stderr, run_dir, args.args, settings
        )
    except ParseError as exc:
        _fail(str(exc))

    if args.check:
        from crab.cli.wrappers_catalog import row_differences

        with open(args.check) as f:
            expected = json.load(f)
        diffs = row_differences(parsed.rows, expected)
        if diffs:
            for line in diffs:
                print(line, file=sys.stderr)
            sys.exit(1)
        print(f"ok: {len(parsed.rows)} rows match {args.check}")
        return

    if args.json:
        print(json.dumps({"rows": parsed.rows, "legacy_shape": parsed.legacy}, indent=2))
        return
    fields = list(getattr(app, "keys", []) or []) + [m["name"] for m in app.metadata]
    writer = csv.DictWriter(sys.stdout, fieldnames=fields, lineterminator="\n")
    writer.writeheader()
    writer.writerows(parsed.rows)


def _recipe_launcher(receipt_id: str) -> str:
    """The launcher a setup recipe with this benchmark id needs ("" for an id no recipe has)."""
    import contextlib

    from crab.setup.registry import discover_recipes

    # A recipe that fails to import prints a warning: keep it off stdout, which may carry --json.
    with contextlib.redirect_stdout(sys.stderr):
        recipes = discover_recipes()
    for recipe in recipes:
        if recipe.benchmark_id == receipt_id:
            return recipe.launcher_override
    return ""


def handle_receipts_set(args: argparse.Namespace) -> None:
    import crab.setup.memory as memory
    from crab.cli.contract import CONTRACT_SCHEMA
    from crab.fsutil import absolute_binary

    if not _RECEIPT_ID.match(args.id):
        _fail(f"receipt id {args.id!r} may only use letters, digits, '_', '-' and '.'")
    try:
        # A bare name that is a file in this folder means that file; any other stays a command.
        args.binary = absolute_binary(args.binary, bare_is_path=os.path.exists(args.binary))
    except ValueError as error:
        _fail(str(error))
    on_path = os.sep not in args.binary and shutil.which(args.binary) is not None
    if not args.allow_missing and not os.path.exists(args.binary) and not on_path:
        _fail(f"binary {args.binary} does not exist (use --allow-missing to record it anyway)")

    receipt = {
        "id": args.id,
        "type": "binary",
        "binary_path": args.binary,
        "launcher_override": args.launcher or _recipe_launcher(args.id),
        "hooks": {"pre_run": list(args.pre_run or []), "post_run": []},
    }
    memory.save_receipt(args.id, receipt)
    if args.json:
        print(json.dumps({"schema": CONTRACT_SCHEMA, "receipt": receipt}, indent=2))
    else:
        print(f"Saved receipt {args.id!r}: {args.binary}")


def _ensure_wrappers(args: argparse.Namespace) -> None:
    """Clone the wrappers on first use for an installed CRAB, except for a `--json` call."""
    if getattr(args, "json", False):
        return
    from crab.cli import wrappers_clone
    from crab.cli.progress_render import reporting

    with reporting(args):
        wrappers_clone.ensure_wrappers_clone(print)


def handle_wrappers_list(args: argparse.Namespace) -> None:
    from crab.cli import contract
    from crab.cli.wrappers_catalog import gather_wrappers

    _ensure_wrappers(args)

    def human(data: dict[str, Any]) -> None:
        print("Search path: " + " > ".join(data["search_path"]))
        for w in data["wrappers"]:
            if not w["loadable"]:
                print(f"  {w['relpath']:<40} cannot load: {w['error']}")
                continue
            binary = w["binary"]
            where = f"{binary['status']}: {binary['path']}" if binary["path"] else binary["status"]
            print(f"  {w['relpath']:<40} binary {where}")

    contract.emit(gather_wrappers(), args.json, human)


def _metric_text(metric: dict[str, Any]) -> str:
    """`name (unit, role, converges)`: the unit shows `-` when empty, role and flag when set."""
    parts = [metric["unit"] or "-"]
    if metric["role"]:
        parts.append(metric["role"])
    if metric["conv"]:
        parts.append("converges")
    return f"{metric['name']} ({', '.join(parts)})"


def handle_wrappers_show(args: argparse.Namespace) -> None:
    from crab.cli import contract
    from crab.cli.wrappers_show import BadWrapperPath, show_wrapper

    try:
        data = show_wrapper(args.relpath, source=args.source)
    except LookupError as exc:
        _fail(str(exc))
    except BadWrapperPath as exc:
        reason = str(exc) if str(exc) != args.relpath else ""
        _fail(
            f"show takes a path relative to the wrappers folders, got {args.relpath}"
            + (f" ({reason})" if reason else "")
        )

    def human(data: dict[str, Any]) -> None:
        print(data["relpath"])
        print(f"  folder: {data['folder']}")
        if data["moved_from"]:
            print(f"  moved from: {data['moved_from']}")
        if not data["loadable"]:
            print(f"  cannot load: {data['error']}")
        description = data["description"]
        if description["text"]:
            print(
                f"  about ({description['source']}, {description['path']}): {description['text']}"
            )
        if data["metrics"]:
            shown = ", ".join(_metric_text(m) for m in data["metrics"])
            print(f"  metrics: {shown}")
        binary = data["binary"]
        where = f"{binary['status']}: {binary['path']}" if binary["path"] else binary["status"]
        print(f"  executable: {data['executable'] or '-'}, binary {where}")
        source = data["source"]
        print(f"  source: {source['url'] or 'no GitHub URL'}")
        print(f"  local: {'yes' if data['local'] else 'no'}")
        if data["samples"]:
            print("  samples: " + ", ".join(s["name"] for s in data["samples"]))
        if "code" in data:
            print()
            print(data["code"]["text"], end="")
            if data["code"]["truncated"]:
                print("\n[truncated]")

    contract.emit(data, args.json, human)


def handle_wrappers_test(args: argparse.Namespace) -> None:
    from crab.cli.contract import CONTRACT_SCHEMA
    from crab.cli.wrappers_catalog import run_samples

    _ensure_wrappers(args)
    try:
        # Wrapper code may print: in JSON mode stdout must stay clean JSON, so use stderr.
        with redirect_stdout(sys.stderr) if args.json else nullcontext():
            results = run_samples(args.apps or None, args.strict)
    except LookupError as exc:
        _fail(str(exc))
    failed = [r for r in results if not r.ok]
    if args.json:
        # The dashboard reads the failed count; a failing case is data here, not an error.
        print(
            json.dumps(
                {
                    "schema": CONTRACT_SCHEMA,
                    "results": [r.as_dict() for r in results],
                    "failed": len(failed),
                },
                indent=2,
            )
        )
        return
    for r in results:
        print(f"{r.status}  {r.label}" + (f": {r.detail}" if r.detail else ""))
    print(f"{len(results) - len(failed)} ok, {len(failed)} failed")
    if failed:
        sys.exit(1)


def handle_wrappers_new(args: argparse.Namespace) -> None:
    from crab.cli.wrappers_catalog import scaffold
    from crab.core.wrapper_paths import wrapper_search_path

    _ensure_wrappers(args)
    search = wrapper_search_path()
    target = Path(args.dir or (search[0] if args.local else search[1]))
    try:
        wrapper = scaffold(args.app, args.name, target)
    except ValueError as exc:
        _fail(str(exc))
    print(f"Created {wrapper}")
    print(f"Edit it, replace samples/ with real output, then run: crab wrappers test {args.app}")


def _wrappers_folder() -> tuple[Path, Path]:
    """The CRAB root and the shared wrappers folder, as `crab update` picks them."""
    from crab.core import wrapper_paths

    return Path(wrapper_paths._CRAB_ROOT), Path(wrapper_paths.wrapper_search_path()[1])


def handle_wrappers_status(args: argparse.Namespace) -> None:
    from crab.cli import contract
    from crab.cli.contract import CONTRACT_SCHEMA
    from crab.cli.progress_render import reporting
    from crab.cli.wrappers_clone import clone_status

    _, wrappers_dir = _wrappers_folder()

    def human(data: dict[str, Any]) -> None:
        if not data["clone"]:
            print(f"{data['dir']}: {data['detail']}")
            return
        branch = f" on {data['branch']}" if data["branch"] else " (detached)"
        counts = [f"{k} {data[k]}" for k in ("behind", "ahead") if data[k]]
        subject = f" {data['subject']}" if data["subject"] else ""
        print(
            f"{data['commit'][:12]}{subject}{branch}: {data['state']}"
            + (f" ({', '.join(counts)})" if counts else "")
        )
        if data["upstream"]["error"]:
            print(f"  GitHub not reachable: {data['upstream']['error']}")
        if data["modified"]:
            print(f"  modified: {', '.join(data['modified'])}")

    with reporting(args):
        status = clone_status(wrappers_dir)
    contract.emit({"schema": CONTRACT_SCHEMA, **status}, args.json, human)


def handle_wrappers_pull(args: argparse.Namespace) -> None:
    from crab.cli import contract, wrappers_clone
    from crab.cli.contract import CONTRACT_SCHEMA
    from crab.cli.gitops import GitError, is_repo_root, superproject_root
    from crab.cli.progress_render import reporting

    root, wrappers_dir = _wrappers_folder()
    superproject = superproject_root(wrappers_dir) if is_repo_root(wrappers_dir) else None
    if superproject is not None:
        _fail(
            f"wrappers pull stopped: the wrappers clone {wrappers_dir} is a submodule of "
            f"{superproject}: update the umbrella (`git pull`, then `git submodule update "
            "--init`), not the wrappers alone.",
            1,
        )
    try:
        modified = wrappers_clone.modified_files(wrappers_dir)
    except GitError as exc:
        _fail(f"wrappers pull stopped: {exc}", 1)
    if modified:
        _fail(
            f"wrappers pull stopped: {wrappers_dir} has local edits to tracked files: "
            f"{', '.join(modified)}; commit, stash or move them to local/wrappers, then pull again",
            1,
        )
    try:
        with reporting(args):
            entry = wrappers_clone.update_wrappers_clone(
                root, wrappers_dir, wrappers_clone.WRAPPERS_REPO_URL
            )
    except GitError as exc:
        _fail(f"wrappers pull stopped: {exc}", 1)

    def human(data: dict[str, Any]) -> None:
        detail = data.get("detail") or (
            f"{data['old']} -> {data['new']}" if data["old"] else data["new"] or ""
        )
        print(f"wrappers: {data['action']}" + (f" ({detail})" if detail else ""))

    contract.emit({"schema": CONTRACT_SCHEMA, **entry}, args.json, human)


def register(subparsers: Any) -> None:
    """Add the `parse` and `receipts` commands to the main CLI."""
    parser_parse = subparsers.add_parser(
        "parse", help="Parse saved output with a wrapper, as a run would"
    )
    parser_parse.add_argument(
        "wrapper", help="Wrapper file (relative paths use CRAB_PATH_WRAPPERS)."
    )
    parser_parse.add_argument("output", help="File holding the application's stdout.")
    parser_parse.add_argument("--stderr", default=None, help="File holding its stderr.")
    parser_parse.add_argument(
        "--dir",
        default=None,
        help="Run directory with the files it wrote (default: output's folder).",
    )
    parser_parse.add_argument("--args", default="", help="The app's args string from the config.")
    parser_parse.add_argument(
        "--set", action="append", metavar="KEY=VALUE", help="An extra app config key (repeatable)."
    )
    parser_parse.add_argument("--json", action="store_true", help="Print rows as JSON.")
    parser_parse.add_argument(
        "--check",
        default=None,
        metavar="EXPECTED_JSON",
        help="Compare rows with a JSON list; exit 1 on a difference.",
    )
    parser_parse.set_defaults(func=handle_parse)

    parser_wrappers = subparsers.add_parser("wrappers", help="List, test and create wrappers")
    wrappers_sub = parser_wrappers.add_subparsers(dest="wrappers_command", required=True)
    parser_list = wrappers_sub.add_parser(
        "list", help="Wrappers on the search path and their binaries"
    )
    parser_list.add_argument("--json", action="store_true", help="Emit machine-readable JSON.")
    parser_list.set_defaults(func=handle_wrappers_list)
    parser_show = wrappers_sub.add_parser(
        "show", help="Describe one wrapper: what it is, its metrics, its binary and source"
    )
    parser_show.add_argument(
        "relpath", help="Wrapper path relative to the wrappers folders, e.g. blink/alltoall/a.py."
    )
    parser_show.add_argument("--json", action="store_true", help="Emit machine-readable JSON.")
    parser_show.add_argument(
        "--source",
        action="store_true",
        help="Include the wrapper's source text (at most 256 KiB).",
    )
    parser_show.set_defaults(func=handle_wrappers_show)
    parser_status = wrappers_sub.add_parser(
        "status",
        help="Show the shared wrappers clone's commit and whether it is behind GitHub",
    )
    parser_status.add_argument("--json", action="store_true", help="Emit machine-readable JSON.")
    parser_status.set_defaults(func=handle_wrappers_status)
    parser_pull = wrappers_sub.add_parser(
        "pull", help="Fast-forward the shared wrappers clone, or clone it when missing"
    )
    parser_pull.add_argument("--json", action="store_true", help="Emit machine-readable JSON.")
    parser_pull.set_defaults(func=handle_wrappers_pull)
    parser_test = wrappers_sub.add_parser("test", help="Run the sample cases of each app")
    parser_test.add_argument("apps", nargs="*", help="App folders to test (default: all).")
    parser_test.add_argument(
        "--strict",
        action="store_true",
        help="Fail on wrappers with no sample unless listed in unverified.txt.",
    )
    parser_test.add_argument(
        "--json",
        action="store_true",
        help="Emit machine-readable JSON; exit 0 even when cases fail (see `failed`).",
    )
    parser_test.set_defaults(func=handle_wrappers_test)
    parser_new = wrappers_sub.add_parser(
        "new", help="Create a wrapper with a passing example sample"
    )
    parser_new.add_argument("app", help="App folder name, e.g. hpl.")
    parser_new.add_argument(
        "--name", default=None, help="Wrapper file name (default: the app name)."
    )
    parser_new.add_argument(
        "--local", action="store_true", help="Create it in local/wrappers (private, untracked)."
    )
    parser_new.add_argument(
        "--dir", default=None, help="Create it in this wrappers folder instead."
    )
    parser_new.set_defaults(func=handle_wrappers_new)

    parser_receipts = subparsers.add_parser("receipts", help="Manage benchmark receipts")
    receipts_sub = parser_receipts.add_subparsers(dest="receipts_command", required=True)
    parser_set = receipts_sub.add_parser("set", help="Record where a benchmark's binary lives")
    parser_set.add_argument("id", help="The wrapper's benchmark_id.")
    parser_set.add_argument(
        "--binary",
        required=True,
        help="Full path to the executable (~ is expanded; a relative path is made absolute "
        "from where you run this), or a command name on PATH (stored as typed).",
    )
    parser_set.add_argument(
        "--pre-run",
        action="append",
        dest="pre_run",
        help="Command to run before each launch (repeatable).",
    )
    parser_set.add_argument(
        "--launcher",
        default="",
        choices=["srun", "mpirun"],
        help="Override the preset's launcher for this benchmark (default: use the preset's).",
    )
    parser_set.add_argument(
        "--allow-missing",
        action="store_true",
        help="Record the path even if it does not exist here.",
    )
    parser_set.add_argument("--json", action="store_true", help="Print the saved receipt as JSON.")
    parser_set.set_defaults(func=handle_receipts_set)
