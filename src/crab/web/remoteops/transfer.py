"""Stage an authored config on the target machine before submitting it.

The config JSON is written to a per-profile staging directory so
``crab run <staged>`` can read it without
inventing a separate upload mechanism. For an SSH profile that is
``<crab_dir>/.web_staging`` inside the existing CRAB checkout (``<remote_crab>/.crab_web_staging``
when the profile names its own crab command, which has no checkout); for the
``local`` transport (no checkout concept: see ``crab_cli.build_crab_command``)
it's a ``web_staging`` folder under the backend's own data dir. Staged files
are not cleaned up automatically (kept for post-hoc debugging on the cluster),
and each gets a unique name, so two submits of similarly named configs never
share a file.
"""

from __future__ import annotations

import json
import re
import secrets

from crab.web.connections.transport import Transport
from crab.web.errors import RemoteCommandError
from crab.web.remoteops.crab_cli import crab_dir, output_tail, remote_path_expr
from crab.web.settings import Settings, get_settings
from crab.web.store.profiles import Profile

_NON_SLUG = re.compile(r"[^a-z0-9]+")


def _slug(name: str) -> str:
    s = _NON_SLUG.sub("-", name.strip().lower()).strip("-")
    return s or "config"


def staging_dir(profile: Profile, settings: Settings | None = None) -> str:
    """Where staged configs live for this profile (raw path, `~` preserved)."""
    if profile.is_local():
        s = settings or get_settings()
        return str(s.data_dir / "web_staging")
    if profile.crab_command is not None:
        # No <base>/CRAB checkout to put it in, and none is created just for staging.
        return f"{profile.remote_crab.rstrip('/') or '~'}/.crab_web_staging"
    return f"{crab_dir(profile)}/.web_staging"


async def stage_config(
    transport: Transport,
    profile: Profile,
    config: dict,
    name: str,
    *,
    settings: Settings | None = None,
    timeout: float = 30.0,
) -> str:
    """Write ``config`` to a JSON file in the staging dir; return its absolute path.

    ``staging_dir`` may contain a literal ``~`` for SSH profiles. Only a shell
    can expand that (``mkdir -p "$HOME/..."`` via ``remote_path_expr``), but
    the write goes over SFTP, which has no shell and does no expansion of its
    own: so mkdir and the write could target different trees if each handled
    ``~`` separately. Instead, one shell round-trip resolves the directory to
    an absolute path (``cd ... && pwd``) that mkdir, the SFTP write, and the
    returned path (used later as a ``crab run`` arg) all share.
    """
    remote_dir = staging_dir(profile, settings)
    quoted_dir = remote_path_expr(remote_dir)
    # 700: the staged files hold the user's campaign, so no other account may read them.
    # Best effort: in a shared checkout another account may own the folder, and chmod
    # then fails; staging must still work, so only pwd decides the exit code.
    resolve_cmd = f"mkdir -p {quoted_dir} && cd {quoted_dir} && (chmod 700 . ; pwd)"
    result = await transport.run(resolve_cmd, timeout=timeout)
    if not result.ok:
        raise RemoteCommandError(
            f"Could not create the staging directory {remote_dir}.",
            detail=output_tail(result),
        )
    absolute_dir = result.stdout.strip()
    if not absolute_dir:
        raise RemoteCommandError(f"Could not resolve the staging directory {remote_dir}.")

    remote_path = f"{absolute_dir}/{_slug(name)}-{secrets.token_hex(4)}.json"
    await transport.write_file(remote_path, json.dumps(config, indent=2), timeout=timeout)
    return remote_path
