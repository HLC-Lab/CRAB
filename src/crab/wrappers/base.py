import os
import shlex
import shutil
import sys

import crab.setup.memory as memory
from crab.fsutil import expand_binary, relative_path_word


def sizeof_fmt(num, suffix="B"):
    for unit in ["", "Ki", "Mi", "Gi", "Ti", "Pi", "Ei", "Zi"]:
        if abs(num) < 1024.0:
            return f"{num:.0f}{unit}{suffix}"
        num /= 1024.0
    return f"{num:f}Yi{suffix}"


class MissingBinaryError(RuntimeError):
    """No binary could be found for a wrapper from any of its sources."""


class base:
    # Version of the wrapper contract this class implements.
    wrapper_api = 1
    # Metrics read_data returns, in order: [{"name", "unit", "conv"}, ...].
    metadata: list = []
    # Sweep dimensions each result row carries (e.g. ["size"]); [] for one point per sample.
    keys: list = []
    # Executable name looked up on PATH when neither the config nor a receipt names a binary.
    executable = ""
    # Set by find_binary: the first path of a receipt or wrapper default that does not exist.
    _absent_binary: str | None = None
    _bad_config_binary: str | None = None
    # Set by the runner before launch: the app's placed cores (None means the launcher's default),
    # whether it competes for shared cores with co-located apps, and the variables its ranks run
    # with.
    cpu_list: tuple[int, ...] | None = None
    shared_cores = False
    # Size recorded in the CSV when the app's args have no `-msgsize` (a program with a default size sets it).
    default_msg_size: int = 0
    # The launcher this program needs: "srun", "mpirun" or "" (no preference, use the preset's). A
    # receipt's launcher_override and the experiment's `launcher` option beat it; it beats the
    # preset's launcher. An "srun" hint is dropped under a local scheduler.
    launcher_hint: str = ""

    def __init_subclass__(cls, **kwargs):
        """Install the module-level `read_data(path)` SbatchMan's `visualize --crab` calls.

        That tool loads a wrapper file and calls `read_data(path)` on the module, while CRAB
        wrappers keep `read_data` as an app method. A subclass named `app` therefore gets a module
        function that replays one saved run, unless the module defines its own `read_data`.
        """
        super().__init_subclass__(**kwargs)
        if cls.__name__ != "app":
            return
        from crab.wrappers.replay import module_read_data

        # A wrapper loaded with spec_from_file_location is not in sys.modules: find the module
        # globals through the frames, where `__name__` is the module the class was written in.
        frame = sys._getframe(1)
        while frame is not None:
            if frame.f_globals.get("__name__") == cls.__module__:
                frame.f_globals.setdefault("read_data", module_read_data(cls))
                break
            frame = frame.f_back

    @property
    def app_env(self) -> dict[str, str]:
        return self.__dict__.get("_app_env", {})

    @app_env.setter
    def app_env(self, value: dict[str, str]) -> None:
        self.__dict__["_app_env"] = value

    def __init__(self, id_num, collect_flag, args):
        self.id_num = id_num
        self.args = args
        self.collect_flag = collect_flag
        self.node_list = []
        self.num_nodes = 0
        self.process = None

    @property
    def benchmark_id(self) -> str:
        """Override this in your wrapper to link to the setup receipt."""
        return ""

    def get_receipt(self):
        if not self.benchmark_id:
            return None
        return memory.get_receipt(self.benchmark_id)

    def get_pre_commands(self) -> list:
        receipt = self.get_receipt()
        if receipt and "hooks" in receipt:
            return receipt["hooks"].get("pre_run", [])
        return []

    def get_launcher_override(self) -> str:
        receipt = self.get_receipt()
        if receipt:
            return receipt.get("launcher_override", "")
        return ""

    def get_binary_path(self):
        receipt = self.get_receipt()
        if receipt:
            return receipt.get("binary_path")
        return None

    def set_process(self, process):
        self.process = process

    def set_output(self, stdout, stderr):
        # An app's output is not guaranteed UTF-8, and the stderr cap can cut inside a character.
        self.stdout = stdout.decode("utf-8", errors="replace")
        self.stderr = stderr.decode("utf-8", errors="replace")

    def set_nodes(self, node_list):
        self.node_list = node_list
        self.num_nodes = len(node_list)

    def read_data(self):
        return []

    def get_extra_artifacts(self) -> list[str]:
        """Files to keep from each run, as paths or glob patterns relative to self.run_dir."""
        return []

    def get_bench_name(self):
        return ""

    def get_bench_input(self):
        return ""

    @staticmethod
    def _first_absent_path(command: str) -> str | None:
        """The first token of `command` that names a path (has a separator) and is unusable.

        A default may be a prefix command plus the binary ("/opt/select_nic /opt/bin/x"), so every
        path-like token must be an existing file. A relative token ("bin/x", "./x", "~/x") is
        unusable without looking at the disk: it would mean a different file for each current
        folder, and receipts are stored absolute and expanded. A bare command name has no path to
        check: None.
        """
        try:
            tokens = shlex.split(command)
        except ValueError:
            tokens = command.split()
        for token in tokens:
            if os.sep not in token:
                continue
            if not os.path.isabs(token) or token.startswith("~") or not os.path.isfile(token):
                return token
        return None

    def find_binary(self) -> tuple[str | None, str]:
        """(binary, source): the app's config `binary`, else the receipt or wrapper default, else PATH.

        `source` is "config", "receipt" or "path"; (None, "missing") when nothing gives one.
        A receipt or wrapper-default command counts only when every path in it exists (a bare
        command name cannot be checked and is kept); the first absent path is remembered in
        `_absent_binary` for the error message and the lookup goes on to PATH. The config
        `binary` is the user's explicit choice and is returned even when absent, with `~` and
        `$VAR` expanded; one that still holds a relative path or an unset variable is
        (None, "missing") with no fall-through, and the word is kept in `_bad_config_binary`.
        """
        self._absent_binary = None
        self._bad_config_binary = None
        configured = getattr(self, "binary", None)
        if configured:
            expanded = expand_binary(str(configured))
            bad = relative_path_word(expanded) or self._first_unexpanded_word(expanded)
            if bad is not None:
                self._bad_config_binary = bad
                return None, "missing"
            return expanded, "config"
        from_receipt = self.get_binary_path()
        if from_receipt:
            absent = self._first_absent_path(from_receipt)
            if absent is None:
                return from_receipt, "receipt"
            self._absent_binary = absent
        if self.executable:
            found = shutil.which(self.executable)
            if found:
                return found, "path"
        return None, "missing"

    @staticmethod
    def _first_unexpanded_word(command: str) -> str | None:
        """The first word of `command` that still holds a `$` (a variable that is not set)."""
        try:
            tokens = shlex.split(command)
        except ValueError:
            tokens = command.split()
        for token in tokens:
            if "$" in token:
                return token
        return None

    @staticmethod
    def _is_relative_path(path: str) -> bool:
        """True for a path word that depends on the current folder or was never expanded.

        That is a word with a separator that is not absolute, or starts with `~`. A leftover
        `$HOME/x` or `{dir}/x` counts: it is not absolute either.
        """
        return os.sep in path and (not os.path.isabs(path) or path.startswith("~"))

    def resolve_binary(self) -> str:
        """The binary to launch (see find_binary).

        Raises:
            MissingBinaryError: naming every source that was tried.
        """
        binary, _source = self.find_binary()
        if binary:
            return binary

        if self._bad_config_binary:
            word = self._bad_config_binary
            problem = (
                "holds an unset environment variable"
                if "$" in word
                else "is a relative path, give the full path"
            )
            raise MissingBinaryError(
                f"No binary for {type(self).__module__} (app {self.id_num}). "
                f"The app's 'binary' key in the config: {word!r} {problem} "
                "(a configured binary is never replaced by a receipt or PATH)."
            )

        tried = ["the app's 'binary' key in the config"]
        if self._absent_binary:
            if self._is_relative_path(self._absent_binary):
                tried.append(
                    f"receipt or wrapper default {self._absent_binary!r} (a relative or unexpanded "
                    "path: register it again with crab setup or crab receipts set)"
                )
            else:
                tried.append(f"receipt or wrapper default {self._absent_binary!r} (does not exist)")
        elif self.benchmark_id:
            tried.append(f"receipt {self.benchmark_id!r}")
        else:
            tried.append("no receipt (the wrapper has no benchmark_id)")
        if self.executable:
            tried.append(f"{self.executable!r} on PATH")
        else:
            tried.append("no PATH lookup (the wrapper declares no executable)")
        raise MissingBinaryError(
            f"No binary for {type(self).__module__} (app {self.id_num}). Tried: {'; '.join(tried)}."
        )

    def run_app(self):
        command = self.resolve_binary()
        return f"{command} {self.args}" if self.args else command
