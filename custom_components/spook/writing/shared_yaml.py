"""Read and update YAML and Jinja files explicitly shared by the configuration owner."""

from __future__ import annotations

from contextlib import ExitStack
from hashlib import sha256
import json
import os
import re
from stat import S_IMODE, S_ISDIR, S_ISREG
from threading import Lock
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from lru import LRU

from .config_writing import ConfigConflictError, ConfigStorageError
from .shared_yaml_policy import safe_to_share

if TYPE_CHECKING:
    from collections.abc import Callable
    from pathlib import Path

_MAX_PATH = 240
_MAX_FILES = 128
_MAX_DIRECTORIES = 16
_MARKER = ".spook-directory"
_MANIFEST = "spook-editor.json"
_WORKSPACE_MANIFEST = "spook-workspace.json"
_ROOTS = (
    "themes/",
    "dashboards/",
    "blueprints/automation/",
    "blueprints/script/",
    "blueprints/template/",
)
_SEGMENT = re.compile(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*")
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]")


def _allowed(path: object, *, workspace: bool = False) -> bool:
    if not isinstance(path, str) or len(path) > _MAX_PATH:
        return False

    # Custom templates are individually granted workspace files. Directory
    # grants and file management always require a YAML path.
    if workspace and path.startswith("custom_templates/"):
        return path.endswith(".jinja") and _safe_segments(path)
    return (
        path.endswith((".yaml", ".yml"))
        and (
            path.startswith(_ROOTS)
            or (
                workspace
                and (
                    "/" not in path
                    or path.startswith(
                        (
                            "packages/",
                            "includes/",
                            "automations/",
                            "scripts/",
                            "scenes/",
                        )
                    )
                )
            )
        )
        and _safe_segments(path)
    )


def _safe_segments(path: str) -> bool:
    return all(
        _SEGMENT.fullmatch(part) and part.lower() not in {"secrets.yaml", "secrets.yml"}
        for part in path.split("/")
    )


def _check_same(original: os.stat_result, current: os.stat_result) -> None:
    """Reject replacement, linking or changes during open or read."""
    if not os.path.samestat(original, current):
        raise ValueError
    if S_ISREG(original.st_mode) and (
        current.st_nlink != 1
        or current.st_size != original.st_size
        or current.st_mtime_ns != original.st_mtime_ns
        or current.st_ctime_ns != original.st_ctime_ns
    ):
        raise ValueError


def _verify(parent: int, name: str, original: os.stat_result) -> None:
    _check_same(original, os.stat(name, dir_fd=parent, follow_symlinks=False))


def _open(stack: ExitStack, parent: int, name: str, *, directory: bool) -> int:
    """Keep ancestors open and recheck all bindings before returning any result."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    if directory:
        if not S_ISDIR(info.st_mode):
            raise ValueError
        flags |= os.O_DIRECTORY
    elif not S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError
    fd = os.open(name, flags, dir_fd=parent)
    stack.callback(os.close, fd)
    _check_same(info, os.fstat(fd))
    stack.callback(_verify, parent, name, info)
    return fd


def _root(stack: ExitStack, root: Path) -> int:
    """Walk even the configuration root without following links."""
    if root.anchor != "/" or ".." in root.parts:
        raise ValueError
    if (
        os.open not in os.supports_dir_fd
        or os.stat not in os.supports_dir_fd
        or os.stat not in os.supports_follow_symlinks
        or not all(
            hasattr(os, flag) for flag in ("O_DIRECTORY", "O_NOFOLLOW", "O_NONBLOCK")
        )
    ):
        raise ValueError
    fd = os.open("/", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    stack.callback(os.close, fd)
    for name in root.parts[1:]:
        fd = _open(stack, fd, name, directory=True)
    return fd


def _read(stack: ExitStack, folder: int, path: str, limit: int) -> str:
    *parents, name = path.split("/")
    for part in parents:
        folder = _open(stack, folder, part, directory=True)
    fd = _open(stack, folder, name, directory=False)
    size = os.fstat(fd).st_size
    if size > limit:
        raise ValueError
    with os.fdopen(fd, "rb", closefd=False) as stream:
        data = stream.read(limit + 1)
    if len(data) != size:
        raise ValueError
    text = data.decode("utf-8")
    if _CONTROL.search(text):
        raise ValueError
    return text


def _manifest(
    stack: ExitStack,
    folder: int,
    *,
    workspace: bool,
    removing: str | None = None,
    reading: bool = False,
) -> tuple[list[str], list[str], list[str], dict[str, str]]:
    # Preserve object pairs so duplicate "files" keys cannot replace a grant.
    pairs: Any = json.loads(
        _read(
            stack,
            folder,
            _WORKSPACE_MANIFEST if workspace else _MANIFEST,
            64 * 1024,
        ),
        object_pairs_hook=tuple,
    )
    if not isinstance(pairs, tuple) or not pairs:
        raise ValueError
    grants = dict(pairs)
    if len(grants) != len(pairs) or set(grants) not in (
        {"files"},
        {"files", "writable"} if workspace else {"files"},
        {"files", "managed_directories"} if workspace else {"files"},
        {"files", "writable", "managed_directories"} if workspace else {"files"},
    ):
        raise ValueError
    files = grants["files"]
    writable = grants.get("writable", [])
    if (
        not isinstance(files, list)
        or len(files) > _MAX_FILES
        or not all(_allowed(path, workspace=workspace) for path in files)
        or len(set(files)) != len(files)
    ):
        raise ValueError
    if (
        not isinstance(writable, list)
        or not all(isinstance(item, str) and item in files for item in writable)
        or len(set(writable)) != len(writable)
    ):
        raise ValueError
    directories = grants.get("managed_directories", [])
    if (
        not isinstance(directories, list)
        or len(directories) > _MAX_DIRECTORIES
        or not all(
            isinstance(d, str) and _allowed(f"{d}/a.yml", workspace=True)
            for d in directories
        )
        or len(set(directories)) != len(directories)
        or any(path.rpartition("/")[0] in directories for path in files)
    ):
        raise ValueError
    revisions = _expand_directories(
        folder, files, writable, directories, reading=reading
    )
    for path, revision in revisions.items():
        if path != removing:
            stack.callback(_verify_marker, folder, path, revision)
    return files, writable, directories, revisions


def _expand_directories(
    folder: int,
    files: list[str],
    writable: list[str],
    directories: list[str],
    *,
    reading: bool,
) -> dict[str, str]:
    created: dict[str, str] = {}
    # Only follow folders created via this interface. A direct grant does
    # not give access to arbitrary existing subtrees.
    pending = list(reversed(directories))
    while pending:
        directory = pending.pop()
        found, children = _children(
            folder, directory, _MAX_FILES - len(files), reading=reading
        )
        for child, revision in children.items():
            if child in directories:
                continue
            if len(directories) >= _MAX_DIRECTORIES or any(
                path.rpartition("/")[0] == child for path in files
            ):
                raise ValueError
            directories.append(child)
            pending.append(child)
            created[child] = revision
        files.extend(found)
        writable.extend(found)
    return created


def _identity(folder: int, path: str) -> str:
    info = os.fstat(folder)
    return f"{info.st_dev}:{info.st_ino}:{path}:"


def _marker(folder: int, path: str) -> str:
    with ExitStack() as stack:
        marker = _read(stack, folder, _MARKER, 512)
        if not re.fullmatch(
            re.escape(_identity(folder, path)) + "[a-f0-9]{32}", marker
        ):
            raise ValueError
        return marker


def _verify_marker(folder: int, path: str, revision: str) -> None:
    # Binding changes between the grant scan and a subsequent file open
    # must invalidate the result, even if the new folder uses the same name.
    with ExitStack() as stack:
        child = _directory(stack, folder, path)
        if sha256(_marker(child, path).encode()).hexdigest() != revision:
            raise ValueError


# Only reuse flat directory names during reads. Listings and writes always
# scan. Every read still verifies the manifest, ancestors and requested file.
_FLAT_NAMES: LRU = LRU(64)
_NAMES_LOCK = Lock()


def _children(
    folder: int, directory: str, limit: int, *, reading: bool
) -> tuple[list[str], dict[str, str]]:
    with ExitStack() as scan:
        parent = _directory(scan, folder, directory)
        info = os.fstat(parent)
        key = (directory, info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns)
        if reading:
            with _NAMES_LOCK:
                names = _FLAT_NAMES.get(key)
            if names is not None:
                if len(names) > limit:
                    raise ValueError
                return list(names), {}
        found, children, flat = _scan_children(parent, directory, limit)
    if flat:
        with _NAMES_LOCK:
            _FLAT_NAMES[key] = tuple(found)
    return found, children


def _scan_children(
    parent: int, directory: str, limit: int
) -> tuple[list[str], dict[str, str], bool]:
    flat = True
    found = []
    children = {}
    with os.scandir(parent) as entries:
        for entry in entries:
            path = f"{directory}/{entry.name}"
            if entry.is_dir(follow_symlinks=False) and _allowed(
                f"{path}/a.yml", workspace=True
            ):
                # A marker inside a child can change without touching the parent.
                flat = False
                try:
                    with ExitStack() as child:
                        fd = _open(child, parent, entry.name, directory=True)
                        marker = _marker(fd, path)
                except OSError, ValueError:
                    continue
                children[path] = sha256(marker.encode()).hexdigest()
                if len(children) > _MAX_DIRECTORIES:
                    raise ValueError
                continue
            if not _allowed(path, workspace=True) or not entry.is_file(
                follow_symlinks=False
            ):
                continue
            if entry.stat(follow_symlinks=False).st_nlink != 1:
                # Removing a link elsewhere can make this file eligible.
                flat = False
                continue
            found.append(path)
            if len(found) > limit:
                raise ValueError
    return sorted(found), dict(sorted(children.items())), flat


def _directory(stack: ExitStack, folder: int, directory: str) -> int:
    for part in directory.split("/"):
        folder = _open(stack, folder, part, directory=True)
    return folder


def _file_revisions(folder: int, files: list[str]) -> dict[str, str]:
    """Hint which granted files need a new read. Never use these for writes."""
    grouped: dict[str, list[str]] = {}
    for path in files:
        grouped.setdefault(path.rpartition("/")[0], []).append(path)

    revisions = {}
    for directory, paths in grouped.items():
        # Verify each ancestor once per directory. A missing or replaced
        # directory must not invalidate unrelated grants.
        markers = {}
        try:
            with ExitStack() as stack:
                parent = _directory(stack, folder, directory) if directory else folder
                for path in paths:
                    try:
                        info = os.stat(
                            path.rpartition("/")[2],
                            dir_fd=parent,
                            follow_symlinks=False,
                        )
                    except OSError:
                        continue
                    if not S_ISREG(info.st_mode) or info.st_nlink != 1:
                        continue
                    identity = (
                        info.st_dev,
                        info.st_ino,
                        info.st_size,
                        info.st_mtime_ns,
                        info.st_ctime_ns,
                    )
                    markers[path] = sha256(str(identity).encode()).hexdigest()
        except OSError, ValueError:
            continue
        revisions.update(markers)
    return revisions


def workspace_grants(
    root: Path, *, include_revisions: bool = False
) -> dict[str, list[str] | dict[str, str] | bool | None]:
    """Advertise writable paths only after an explicit grant."""
    try:
        with ExitStack() as stack:
            folder = _root(stack, root)
            # A home that never shared anything is not a broken one. Only the
            # manifest itself counts: a file it names can be missing as well.
            try:
                os.stat(_WORKSPACE_MANIFEST, dir_fd=folder, follow_symlinks=False)
            except FileNotFoundError:
                return {"files": None, "missing": True}
            files, writable, directories, created = _manifest(
                stack, folder, workspace=True
            )
            return {
                "files": files,
                **(
                    {"file_revisions": _file_revisions(folder, files)}
                    if include_revisions
                    else {}
                ),
                **({"writable": writable} if writable else {}),
                **({"created_directories": created} if created else {}),
                **({"managed_directories": directories} if directories else {}),
            }
    except OSError, ValueError, RecursionError, NotImplementedError:
        return {"files": None}


def list_shared(root: Path, *, workspace: bool = False) -> list[str] | None:
    """Return the exact ordered grants, or no opt-in for an unsafe manifest."""
    try:
        with ExitStack() as stack:
            return _manifest(stack, _root(stack, root), workspace=workspace)[0]
    except OSError, ValueError, RecursionError, NotImplementedError:
        return None


def read_shared(root: Path, path: str, *, workspace: bool = False) -> str | None:
    """Read under a fresh grant that must remain valid throughout the read."""
    try:
        with ExitStack() as stack:
            folder = _root(stack, root)
            if (
                not _allowed(path, workspace=workspace)
                or path
                not in _manifest(stack, folder, workspace=workspace, reading=True)[0]
            ):
                return None
            return _read(stack, folder, path, 512 * 1024)
    except OSError, ValueError, RecursionError, NotImplementedError:
        return None


_WRITES = Lock()


def save_workspace(
    root: Path, path: str, revision: str, text: str, check: Callable[[], None]
) -> str:
    """Replace one existing file after comparing the exact original bytes."""
    if not _allowed(path, workspace=True) or not safe_to_share(
        text, workspace=True, jinja=path.endswith(".jinja")
    ):
        raise ValueError
    data = text.encode("utf-8")
    if len(data) > 512 * 1024:
        raise ValueError
    try:
        with _WRITES, ExitStack() as stack:
            base = _root(stack, root)
            if path not in _manifest(stack, base, workspace=True)[1]:
                raise ValueError
            directory, name = os.path.split(path)
            folder = _directory(stack, base, directory) if directory else base
            original = os.stat(name, dir_fd=folder, follow_symlinks=False)
            with ExitStack() as read:
                current = _read(read, folder, name, 512 * 1024)
            if sha256(current.encode()).hexdigest() != revision:
                raise ConfigConflictError
            if not safe_to_share(
                current, workspace=True, jinja=path.endswith(".jinja")
            ):
                raise ValueError
            _replace(
                folder,
                name,
                original,
                data,
                lambda: _authorize(root, path, base, folder, check),
            )
    except OSError, RecursionError, NotImplementedError:
        message = "Could not save this configuration file."
        raise ConfigStorageError(message) from None
    return sha256(data).hexdigest()


def _authorize(
    root: Path, path: str, base: int, folder: int, check: Callable[[], None]
) -> None:
    """Recheck the grant and directory bindings after preparing the replacement."""
    with ExitStack() as stack:
        current = _root(stack, root)
        _check_same(os.fstat(base), os.fstat(current))
        if path not in _manifest(stack, current, workspace=True)[1]:
            raise ValueError
        for part in path.split("/")[:-1]:
            current = _open(stack, current, part, directory=True)
        _check_same(os.fstat(folder), os.fstat(current))
    check()


def _replace(
    folder: int,
    name: str,
    original: os.stat_result,
    data: bytes,
    authorize: Callable[[], None],
) -> None:
    """Keep the original intact if preparation or the final checks fail."""
    temporary = f".spook-{uuid4().hex}.tmp"
    fd = os.open(
        temporary,
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
        0o600,
        dir_fd=folder,
    )
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            info = os.fstat(fd)
            if (info.st_uid, info.st_gid) != (original.st_uid, original.st_gid):
                os.fchown(fd, original.st_uid, original.st_gid)
            os.fchmod(fd, S_IMODE(original.st_mode) & 0o777)
            os.fsync(fd)
            prepared = os.fstat(fd)
        authorize()
        _verify(folder, temporary, prepared)
        _verify(folder, name, original)
        os.replace(temporary, name, src_dir_fd=folder, dst_dir_fd=folder)
    except BaseException:
        os.unlink(temporary, dir_fd=folder)
        raise


def _check_limits(
    path: str,
    change: dict[str, str],
    created: dict[str, str],
    files: int,
    directories: int,
) -> None:
    if "mkdir" in change and directories >= _MAX_DIRECTORIES:
        raise ValueError
    if "create" in change and files >= _MAX_FILES:
        raise ValueError
    if "rmdir" in change and created.get(path) != change["revision"]:
        raise ConfigConflictError


def _check_directories(
    root: Path, base: int, path: str, change: dict[str, str], folders: dict[str, int]
) -> None:
    with ExitStack() as fresh:
        other = _root(fresh, root)
        _check_same(os.fstat(base), os.fstat(other))
        current, _, managed, created = _manifest(fresh, other, workspace=True)
        _check_limits(path, change, created, len(current), len(managed))
        for key, fd in folders.items():
            if key not in managed:
                raise ValueError
            _check_same(os.fstat(fd), os.fstat(_directory(fresh, other, key)))


_MANAGE_ERROR = "Could not manage this configuration file."


def manage_workspace(
    root: Path, path: str, change: dict[str, str], check: Callable[[], None]
) -> str:
    """Manage YAML files and empty subfolders within directory grants."""
    _validate_change(path, change)
    directory, _, name = path.rpartition("/")
    destination = change.get("rename")
    target_dir = destination.rpartition("/")[0] if destination else directory
    try:
        with _WRITES, ExitStack() as stack:
            base = _root(stack, root)
            files, _, directories, _ = _manifest(
                stack,
                base,
                workspace=True,
                removing=path if "rmdir" in change else None,
            )
            if directory not in directories or target_dir not in directories:
                raise ValueError
            folder = _directory(stack, base, directory)
            target = (
                _directory(stack, base, target_dir)
                if target_dir != directory
                else folder
            )

            def authorize() -> None:
                check()
                _check_directories(
                    root, base, path, change, {directory: folder, target_dir: target}
                )

            if "mkdir" in change:
                authorize()
                return _mkdir(folder, name, path)
            if "rmdir" in change:
                authorize()
                _rmdir(folder, name, path, change["revision"])
                return change["revision"]
            if "create" in change:
                return _create_yaml(folder, name, change["create"], authorize)
            if path not in files:
                raise ValueError
            return _remove(
                folder,
                name,
                change["revision"],
                (target, destination.rpartition("/")[2]) if destination else None,
                authorize,
            )
    except FileExistsError:
        raise ConfigConflictError from None
    except OSError, RecursionError, NotImplementedError:
        raise ConfigStorageError(_MANAGE_ERROR) from None


def _create_yaml(
    folder: int, name: str, text: str, authorize: Callable[[], None]
) -> str:
    data = text.encode()
    if len(data) > 512 * 1024 or not safe_to_share(text, workspace=True):
        raise ValueError
    _create(folder, name, data, authorize)
    return sha256(data).hexdigest()


def _mkdir(folder: int, name: str, path: str) -> str:
    os.mkdir(name, 0o755, dir_fd=folder)
    with ExitStack() as stack:
        child = _open(stack, folder, name, directory=True)
        info = os.fstat(child)
        with os.scandir(child) as entries:
            if next(entries, None) is not None:
                raise ValueError
        marker = (_identity(child, path) + uuid4().hex).encode()
        try:
            _create(child, _MARKER, marker, lambda: _verify(folder, name, info))
        except BaseException:
            _verify(folder, name, info)
            os.rmdir(name, dir_fd=folder)
            raise
    return sha256(marker).hexdigest()


def _rmdir(folder: int, name: str, path: str, revision: str) -> None:
    with ExitStack() as stack:
        child = _open(stack, folder, name, directory=True)
        info = os.fstat(child)
        original = os.stat(_MARKER, dir_fd=child, follow_symlinks=False)
        marker = _marker(child, path).encode()
        if sha256(marker).hexdigest() != revision:
            raise ConfigConflictError
        with os.scandir(child) as entries:
            if any(entry.name != _MARKER for entry in entries):
                raise ValueError
        _verify(child, _MARKER, original)
        os.unlink(_MARKER, dir_fd=child)
        try:
            _verify(folder, name, info)
            os.rmdir(name, dir_fd=folder)
        except BaseException:
            _create(child, _MARKER, marker, lambda: None)
            raise
        # The directory name no longer exists, so omit the final name check.
        stack.pop_all()
        os.close(child)


def _create(folder: int, name: str, data: bytes, authorize: Callable[[], None]) -> None:
    temporary = f".spook-{uuid4().hex}.tmp"
    fd = os.open(
        temporary,
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
        0o600,
        dir_fd=folder,
    )
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            # The mode Home Assistant gives the files it writes itself.
            os.fchmod(fd, 0o644)
            os.fsync(fd)
            prepared = os.fstat(fd)
        authorize()
        _verify(folder, temporary, prepared)
        os.link(
            temporary, name, src_dir_fd=folder, dst_dir_fd=folder, follow_symlinks=False
        )
    finally:
        os.unlink(temporary, dir_fd=folder)


def _remove(
    folder: int,
    name: str,
    expected: str,
    destination: tuple[int, str] | None,
    authorize: Callable[[], None],
) -> str:
    original = os.stat(name, dir_fd=folder, follow_symlinks=False)
    with ExitStack() as read:
        text = _read(read, folder, name, 512 * 1024)
    if not safe_to_share(text, workspace=True):
        raise ValueError
    revision = sha256(text.encode()).hexdigest()
    if revision != expected:
        raise ConfigConflictError
    authorize()
    _verify(folder, name, original)
    if destination is not None:
        _rename(folder, name, destination, original)
    else:
        os.unlink(name, dir_fd=folder)
    return revision


def _verify_link(folder: int, name: str, original: os.stat_result) -> None:
    info = os.stat(name, dir_fd=folder, follow_symlinks=False)
    if not os.path.samestat(info, original) or info.st_nlink != original.st_nlink + 1:
        raise ValueError


def _rename(
    folder: int, name: str, destination: tuple[int, str], original: os.stat_result
) -> None:
    target_dir, target = destination
    # Atomic no-clobber publication, even on a case-insensitive volume.
    os.link(
        name,
        target,
        src_dir_fd=folder,
        dst_dir_fd=target_dir,
        follow_symlinks=False,
    )
    try:
        _verify_link(folder, name, original)
        _verify_link(target_dir, target, original)
        os.unlink(name, dir_fd=folder)
    except BaseException:
        if os.path.samestat(
            original, os.stat(target, dir_fd=target_dir, follow_symlinks=False)
        ):
            os.unlink(target, dir_fd=target_dir)
        raise


def _validate_change(path: str, change: dict[str, str]) -> None:
    if set(change) in ({"mkdir"}, {"rmdir", "revision"}):
        if not _allowed(f"{path}/a.yml", workspace=True) or path.endswith(
            (".yaml", ".yml")
        ):
            raise ValueError
        return
    if path.endswith(".jinja") or (
        "rename" in change and change["rename"].endswith(".jinja")
    ):
        raise ValueError
    if not _allowed(path, workspace=True):
        raise ValueError
    if set(change) not in ({"create"}, {"revision", "rename"}, {"revision", "delete"}):
        raise ValueError
    if "rename" in change and not _allowed(change["rename"], workspace=True):
        raise ValueError
