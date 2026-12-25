"""Reading sbatch directives (`#SBATCH` lines) the way Slurm reads them.

Slurm splits each line into options: one line may hold several, and most options have a short and a
long spelling. Everything in CRAB that looks for an option in the directives goes through here, so
the job header, the config checks and the node pick agree on what a directive means.
"""

from __future__ import annotations

import re
from typing import Any, NamedTuple

# The long name of sbatch\x27s short options.
_LONG_NAMES = {
    "A": "account",
    "a": "array",
    "B": "extra-node-info",
    "b": "begin",
    "C": "constraint",
    "c": "cpus-per-task",
    "D": "chdir",
    "d": "dependency",
    "e": "error",
    "F": "nodefile",
    "G": "gpus",
    "H": "hold",
    "I": "immediate",
    "i": "input",
    "J": "job-name",
    "k": "no-kill",
    "L": "licenses",
    "M": "clusters",
    "m": "distribution",
    "N": "nodes",
    "n": "ntasks",
    "O": "overcommit",
    "o": "output",
    "p": "partition",
    "Q": "quiet",
    "q": "qos",
    "S": "core-spec",
    "s": "oversubscribe",
    "t": "time",
    "v": "verbose",
    "W": "wait",
    "w": "nodelist",
    "x": "exclude",
}
# Short options without a value: other short options may follow in the same word (`-HN4`).
_SHORT_FLAGS = frozenset("HIOQsvW")

# A word, where quotes keep spaces together; an unmatched quote is an ordinary character.
_WORD = re.compile(r"""(?:[^\s"\x27]|"[^"]*"|\x27[^\x27]*\x27|["\x27])+""")


class SbatchOption(NamedTuple):
    """One option of a directive."""

    name: str  # as written, without dashes: `N` or `nodes`
    key: str  # the long name: `nodes`
    value: str | None
    text: str  # as written: `-N 4`


def sbatch_options(directive: str) -> list[SbatchOption]:
    """The options in one directive, in order; empty when it names none.

    A lone option keeps the directive\x27s whole text. A `#` word starts a comment, as in Slurm.
    """
    pieces: list[list[str]] = []
    for word in _WORD.findall(directive):
        if word.startswith("#"):
            break
        if not pieces or word.startswith("-"):
            while re.match(r"-[A-Za-z]{2}", word) and word[1] in _SHORT_FLAGS:
                pieces.append([word[:2]])
                word = f"-{word[2:]}"
            pieces.append([word])
        else:
            pieces[-1].append(word)
    options = [_option(words) for words in pieces]
    if len(options) == 1:
        options = [options[0]._replace(text=directive.strip())]
    return [option for option in options if option.key]


def _option(words: list[str]) -> SbatchOption:
    first, rest = words[0], " ".join(words[1:])
    if first.startswith("-") and not first.startswith("--"):
        name, attached = first[1:2], first[2:].lstrip("=")
    else:
        name, _, attached = first.lstrip("-").partition("=")
    value = " ".join(part for part in (attached, rest) if part).strip('\x27"')
    return SbatchOption(name, _LONG_NAMES.get(name, name), value or None, " ".join(words))


def directive_texts(directives: Any) -> list[str]:
    """One text per sbatch directive, accepting the legacy dict form."""
    if isinstance(directives, dict):
        texts = []
        for raw_name, value in directives.items():
            if value is False or value is None:
                continue
            name = str(raw_name).lstrip("-")
            option = f"--{_LONG_NAMES.get(name, name)}"
            texts.append(option if value is True else f"{option}={value}")
        return texts
    if isinstance(directives, list):
        return [str(item) for item in directives]
    return []


def all_options(directives: Any) -> list[SbatchOption]:
    """Every option of a list or dict of directives, in order."""
    return [option for text in directive_texts(directives) for option in sbatch_options(text)]


def option_value(directives: Any, key: str) -> str | None:
    """The value of the option with long name `key`; the last one wins, as in Slurm."""
    values = [option.value for option in all_options(directives) if option.key == key]
    return next((value for value in reversed(values) if value), None)
