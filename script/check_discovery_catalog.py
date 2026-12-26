"""Check every entry of Spook's discovery catalog against its upstream.

An entry is reviewed once, at one release of the integration. This finds out
two things about it, every night:

- **Did upstream change?** The files the review rests on (`manifest.json`,
  `config_flow.py`, and any other file its evidence cites) are hashed at the
  latest release and compared with what the entry recorded. A difference is
  an issue to re-review that integration, with the diff. A manifest that
  only moved on in what it says about the integration, like its version, is
  no change on its own. Never two issues for the same change: an open one
  is found first, and moved along when upstream moved on again.
- **Does it still clear the trust bar?** In the Marketplace's own catalog and
  not removed from it, not archived, a release in the last twelve months, a
  config flow, not a built-in integration, no service type Home Assistant
  takes whole, and the review itself still there to read: the reviewed
  release with the files as hashed, and every line the evidence cites. An
  entry that drops below the bar fails the run, so it comes out in the next
  release.

An entry for an integration Home Assistant has built in has no repository
of its own. Its review was read in Home Assistant's, at a release, and is
checked there the same way: the files as hashed, against Home Assistant's
latest release. Its bar is that Home Assistant still has it, with a config
flow.

Only the standard library, so it runs without the project's environment.
Without `--file-issues` it files nothing and prints what it would file.

    GH_TOKEN=$(gh auth token) python3 script/check_discovery_catalog.py
"""

from __future__ import annotations

import argparse
import ast
from dataclasses import dataclass, field
import datetime as dt
import difflib
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import sys
import time
from typing import TYPE_CHECKING, Any
import urllib.error
import urllib.parse
import urllib.request

if TYPE_CHECKING:
    from collections.abc import Sequence

ROOT = Path(__file__).parents[1]
CATALOG = ROOT / "custom_components" / "spook" / "discovery" / "catalog"

API = "https://api.github.com"
RAW = "https://raw.githubusercontent.com"

# Where the Marketplace gets its catalog from, the same repository Home
# Assistant's Marketplace reads (`components/marketplace/const.py`).
MARKETPLACE_CATALOG = "hacs/default"
MARKETPLACE_REMOVED_LISTS = ("removed", "critical", "blacklist")

# What the integrations of Home Assistant look like on the day of the check:
# the development branch, so a clash shows up before it ships.
CORE = "home-assistant/core"

# The library a remote control rule reads its code tables from, and where
# Home Assistant pins its version. A new version can change a table without
# a line of the integration changing.
INFRARED_LIBRARY = "infrared-protocols"
INFRARED_MANIFEST = "homeassistant/components/infrared/manifest.json"
CORE_BRANCH = "dev"

RELEASED_WITHIN = dt.timedelta(days=365)

# Issues stay readable, and GitHub turns away a body over 65536 characters.
DIFF_LIMIT = 20_000
BODY_LIMIT = 60_000

# The two files every review reads, and where an entry keeps their hashes.
REVIEWED_FILES = {
    "manifest.json": "manifest_sha256",
    "config_flow.py": "config_flow_sha256",
}

# What a manifest can change without it mattering to discovery: what it says
# about the integration, not what it matches or which code it runs. A release
# alone is no reason to read a review again. A key that is not here counts,
# also one Home Assistant adds later. So do `requirements`: a config flow can
# lean on its library to tell a device, like kef_connector's evidence citing
# pykefcontrol's `parse_service_info`.
HARMLESS_MANIFEST_KEYS = frozenset(
    {
        "categories",
        "codeowners",
        "connectivity",
        "documentation",
        "issue_tracker",
        "version",
    }
)

# A file of the integration and its lines in an evidence text, as reviewers
# write them: "config_flow.py:474-509, 420-447" or "config_flow.py:180 and
# 2198-2279". Only the file types an integration is made of: evidence also
# cites the device's own code, like firmware in Go or an app in Kotlin, which
# lives in another repository and is read by a person, not by this check.
_LINES = r"\d+(?:-\d+)?"
EVIDENCE = re.compile(
    rf"(?P<file>[\w./-]+\.(?:py|json|yaml|yml)):"
    rf"(?P<lines>{_LINES}(?:(?:,\s*|\s+and\s+){_LINES})*)"
)

ISSUE_TITLE = "Discovery: re-review {domain}, upstream changed between {old} and {new}"
ISSUE_LABEL = "discovery"
MARKER = "<!-- discovery-review: {domain} -->"
CHANGE_MARKER = "<!-- discovery-change: {domain} {ref} {digest} -->"
MARKER_START = "<!-- discovery-"
CHANGE_MARKER_START = "<!-- discovery-change: "
BOT = "github-actions[bot]"

# A release tag goes into a title, a link and a marker. Upstream picks it, so
# only the characters a tag needs get through.
SAFE_REF = re.compile(r"^[A-Za-z0-9._+-]+$")

# A review of an integration Home Assistant has built in reads a release, so
# its files stay put. A branch moves on, and the check would follow it.
CORE_RELEASE = re.compile(r"^\d{4}\.\d{1,2}\.\d+$")

# GitHub turns a busy check away now and then: too many requests, a server
# error, a connection it drops. A read gets asked again a few times, with a
# longer wait each time, before the check gives up on it. A write is not: a
# second one could file a second issue. A 403 only when GitHub says when to
# come back: that is its secondary rate limit, any other 403 is a refusal.
RETRIES = 3
RETRY_SECONDS = 5
LONGEST_WAIT = 60
RETRY_CODES = frozenset({429, 500, 502, 503, 504})


class GitHubError(Exception):
    """GitHub answered, but not with what the check needs."""


def _wait(attempt: int, retry_after: str | None) -> int:
    """Return how many seconds to wait before asking again.

    As long as GitHub says, when it says it in seconds, up to a minute.
    Otherwise twice as long as the time before.
    """
    if retry_after is not None and retry_after.isdigit():
        return min(int(retry_after), LONGEST_WAIT)

    return min(RETRY_SECONDS * 2**attempt, LONGEST_WAIT)


class GitHub:
    """The few GitHub calls the check makes, read and write."""

    def __init__(self, token: str | None) -> None:
        """Keep the token, if there is one."""
        self._token = token

    def _request(
        self, url: str, *, method: str = "GET", body: Any = None
    ) -> bytes | None:
        """Return what a URL answers, or None when it is not there."""
        headers = {"User-Agent": "spook-discovery-catalog-check"}
        if url.startswith(API):
            headers["Accept"] = "application/vnd.github+json"
            headers["X-GitHub-Api-Version"] = "2022-11-28"
            if self._token:
                headers["Authorization"] = f"Bearer {self._token}"

        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"

        request = urllib.request.Request(  # noqa: S310
            url, data=data, headers=headers, method=method
        )
        retries = RETRIES if method == "GET" else 0
        for attempt in range(retries + 1):
            try:
                with urllib.request.urlopen(request, timeout=30) as response:  # noqa: S310
                    return response.read()
            except urllib.error.HTTPError as err:
                # Only a read can find nothing. A write that finds nothing failed.
                if err.code == 404 and method == "GET":  # noqa: PLR2004
                    return None
                retry_after = err.headers.get("Retry-After")
                busy = err.code in RETRY_CODES or (
                    err.code == 403 and retry_after is not None  # noqa: PLR2004
                )
                if not busy or attempt == retries:
                    msg = f"{method} {url}: {err.code} {err.reason}"
                    raise GitHubError(msg) from err
                wait = _wait(attempt, retry_after)
            # A connection dropped before the answer, or halfway through it.
            except (
                urllib.error.URLError,
                http.client.HTTPException,
                ConnectionError,
                TimeoutError,
            ) as err:
                if attempt == retries:
                    msg = f"{method} {url}: {err}"
                    raise GitHubError(msg) from err
                wait = _wait(attempt, None)

            sys.stderr.write(f"GitHub turned {url} away, asking again in {wait}s\n")
            time.sleep(wait)

        # Every way through the loop above returns or raises.
        raise AssertionError

    def api(self, path: str) -> Any:
        """Return the JSON of an API path, or None when it is not there."""
        answer = self._request(f"{API}/{path}")
        return None if answer is None else json.loads(answer)

    def raw(self, repository: str, ref: str, path: str) -> bytes | None:
        """Return a file of a repository at a ref, or None when it is not there."""
        quoted = urllib.parse.quote(f"{repository}/{ref}/{path}")
        return self._request(f"{RAW}/{quoted}")

    def filed_issues(self, repository: str) -> list[dict[str, Any]]:
        """Return the issues the workflow opened earlier, open and closed."""
        issues: list[dict[str, Any]] = []
        page = 1
        while True:
            batch = self.api(
                f"repos/{repository}/issues?state=all&creator="
                f"{urllib.parse.quote(BOT)}&per_page=100&page={page}"
            )
            if not batch:
                return issues
            issues.extend(issue for issue in batch if "pull_request" not in issue)
            page += 1

    def create_issue(self, repository: str, title: str, body: str) -> Any:
        """Open an issue."""
        answer = self._request(
            f"{API}/repos/{repository}/issues",
            method="POST",
            body={"title": title, "body": body, "labels": [ISSUE_LABEL]},
        )
        created = json.loads(answer or b"{}")
        if "number" not in created:
            msg = f"GitHub did not open the issue in {repository}"
            raise GitHubError(msg)
        return created

    def update_issue(self, repository: str, number: int, title: str, body: str) -> None:
        """Rewrite an open issue, and say so in a comment, so people hear of it."""
        self._request(
            f"{API}/repos/{repository}/issues/{number}",
            method="PATCH",
            body={"title": title, "body": body},
        )
        self._request(
            f"{API}/repos/{repository}/issues/{number}/comments",
            method="POST",
            body={
                "body": "Upstream moved on again, the description now has the new diff."
            },
        )


@dataclass(frozen=True)
class Citation:
    """A file the evidence points at, and the last line it points at."""

    file: str
    last_line: int


@dataclass
class Change:
    """Files the review rests on that are different at the latest release."""

    domain: str
    repository: str
    old_ref: str
    new_ref: str
    diffs: dict[str, str]
    hashes: dict[str, str]

    @property
    def digest(self) -> str:
        """Return one short hash for this exact change, to recognise it again."""
        joined = "".join(
            f"{path}={value}" for path, value in sorted(self.hashes.items())
        )
        return hashlib.sha256(joined.encode()).hexdigest()[:16]


@dataclass
class Result:
    """What the check found for one entry."""

    domain: str
    problems: list[str] = field(default_factory=list)
    change: Change | None = None


def sha256(content: bytes) -> str:
    """Return the hash an entry records for a file."""
    return hashlib.sha256(content).hexdigest()


def citations(entry: dict[str, Any]) -> list[Citation]:
    """Return every file and line the evidence of an entry cites, review and rules."""
    texts = [entry["reviewed"]["evidence"]]
    texts.extend(rule["evidence"] for rule in entry["rules"] if "evidence" in rule)

    found: list[Citation] = []
    for text in texts:
        for cited in EVIDENCE.finditer(text):
            numbers = re.findall(r"\d+", cited["lines"])
            found.append(
                Citation(cited["file"], max(int(number) for number in numbers))
            )
    return found


def recorded_hashes(entry: dict[str, Any]) -> dict[str, str]:
    """Return the hash the review recorded per file, by path in the integration."""
    reviewed = entry["reviewed"]
    hashes = dict(reviewed.get("other_files_sha256", {}))
    # The two every review reads come last, so nothing else replaces them.
    hashes.update({path: reviewed[key] for path, key in REVIEWED_FILES.items()})
    return hashes


def entry_repository(entry: dict[str, Any]) -> str:
    """Return the repository an entry was reviewed in: its own, or Home Assistant's."""
    return entry.get("repository", CORE)


def integration_path(github: GitHub, repository: str, ref: str, domain: str) -> str:
    """Return where the integration lives in its repository.

    In Home Assistant's, with the others it has. In a repository of its own,
    the Marketplace's way.
    """
    if repository == CORE:
        return f"homeassistant/components/{domain}/"

    hacs = github.raw(repository, ref, "hacs.json")
    if hacs is not None:
        try:
            settings = json.loads(hacs)
        except ValueError:
            settings = None
        if isinstance(settings, dict) and settings.get("content_in_root"):
            return ""
    return f"custom_components/{domain}/"


def unified_diff(path: str, old: bytes | None, new: bytes | None) -> str:
    """Return the diff of one file between two releases, cut to a readable size."""
    old_lines = (old or b"").decode(errors="replace").splitlines(keepends=True)
    new_lines = (new or b"").decode(errors="replace").splitlines(keepends=True)
    # Every line ends in a newline, also the last line of a file without one,
    # so the fence after the diff is a line of its own and closes the block.
    diff = "".join(
        line if line.endswith("\n") else line + "\n"
        for line in difflib.unified_diff(old_lines, new_lines, f"a/{path}", f"b/{path}")
    )
    if len(diff) > DIFF_LIMIT:
        diff = diff[:DIFF_LIMIT] + "\n... cut here, the compare link has the rest\n"
    return diff


@dataclass
class Upstream:
    """What the check reads once and uses for every entry."""

    marketplace: set[str]
    removed: set[str]
    core_domains: set[str]
    core_zeroconf: dict[str, list[dict[str, Any]]]


def read_upstream(github: GitHub) -> Upstream:
    """Read the Marketplace's catalog and Home Assistant's own integrations."""
    marketplace_raw = github.raw(MARKETPLACE_CATALOG, "master", "integration")
    if marketplace_raw is None:
        msg = "The Marketplace's catalog is not where it used to be"
        raise GitHubError(msg)
    marketplace = {name.lower() for name in json.loads(marketplace_raw)}

    removed: set[str] = set()
    for listing in MARKETPLACE_REMOVED_LISTS:
        # A list that moved is not an empty list: nothing removed would pass.
        content = github.raw(MARKETPLACE_CATALOG, "master", listing)
        if content is None:
            msg = f"The Marketplace's {listing} list is not where it used to be"
            raise GitHubError(msg)
        for item in json.loads(content):
            name = item if isinstance(item, str) else item["repository"]
            removed.add(name.lower())

    tree = github.api(f"repos/{CORE}/git/trees/{CORE_BRANCH}:homeassistant/components")
    if tree is None or tree.get("truncated"):
        msg = "Cannot read the integrations of Home Assistant"
        raise GitHubError(msg)
    core_domains = {item["path"] for item in tree["tree"] if item["type"] == "tree"}

    generated = github.raw(CORE, CORE_BRANCH, "homeassistant/generated/zeroconf.py")
    core_zeroconf = generated_value(generated or b"", "ZEROCONF")

    return Upstream(marketplace, removed, core_domains, core_zeroconf)


def generated_value(source: bytes, name: str) -> Any:
    """Return the literal value a generated file of Home Assistant assigns to a name."""
    for node in ast.parse(source).body:
        if (
            isinstance(node, ast.Assign)
            and isinstance(node.targets[0], ast.Name)
            and node.targets[0].id == name
        ):
            return ast.literal_eval(node.value)

    msg = f"Home Assistant's generated files no longer have {name}"
    raise GitHubError(msg)


def check_entry(
    github: GitHub, upstream: Upstream, entry: dict[str, Any], today: dt.date
) -> Result:
    """Check one entry against its upstream, and return what is wrong or changed."""
    result = Result(entry["domain"])
    repository = entry_repository(entry)

    about = github.api(f"repos/{repository}")
    if about is None:
        result.problems.append(f"{repository} is gone from GitHub")
        return result

    _check_sources(upstream, entry, result.problems)
    latest_ref = _check_alive(github, repository, about, today, result.problems)
    reviewed_files = _check_review(github, entry, result.problems)
    if latest_ref is not None:
        result.change = _check_latest(
            github, entry, latest_ref, reviewed_files, result.problems
        )
    return result


def _check_sources(
    upstream: Upstream, entry: dict[str, Any], problems: list[str]
) -> None:
    """Check the Marketplace still has the integration, and Home Assistant does not.

    The other way around for an integration Home Assistant has built in.
    """
    domain = entry["domain"]
    if "repository" not in entry:
        if domain not in upstream.core_domains:
            # On purpose before it ships: a heads-up, like a clash below.
            problems.append(
                f"Home Assistant's development branch no longer has {domain}"
            )
        return

    repository = entry["repository"].lower()

    if repository not in upstream.marketplace:
        problems.append(f"{entry['repository']} is not in the Marketplace's catalog")
    if repository in upstream.removed:
        problems.append(f"{entry['repository']} was removed from the Marketplace")

    # Home Assistant itself, on its development branch.
    if domain in upstream.core_domains:
        problems.append(f"Home Assistant has a built-in integration named {domain}")
    for rule in entry["rules"]:
        if rule["protocol"] != "zeroconf":
            continue
        # Service types are not case sensitive, and Home Assistant writes some
        # with capitals. An empty name or properties is no condition either,
        # and neither is a name of only wildcards: it matches every name. A
        # property still is, also as `*`: the device has to announce it.
        service_type = rule["match"]["type"]
        taken_by = [
            matcher["domain"]
            for core_type, matchers in upstream.core_zeroconf.items()
            if core_type.lower() == service_type.lower()
            for matcher in matchers
            if not matcher.get("name", "").strip("*") and not matcher.get("properties")
        ]
        if taken_by:
            problems.append(
                f"{service_type} is taken whole by {', '.join(sorted(taken_by))}"
            )


def _check_alive(
    github: GitHub,
    repository: str,
    about: dict[str, Any],
    today: dt.date,
    problems: list[str],
) -> str | None:
    """Check the repository is maintained, and return the tag of its latest release."""
    if about.get("archived"):
        problems.append(f"{repository} is archived")

    release = github.api(f"repos/{repository}/releases/latest")
    if release is None:
        problems.append(f"{repository} has no release")
        return None

    latest_ref = release["tag_name"]
    if not SAFE_REF.match(latest_ref):
        problems.append(
            f"{repository} released a tag Spook will not file: {latest_ref!r}"
        )
        return None

    published = dt.datetime.fromisoformat(release["published_at"]).date()
    if today - published > RELEASED_WITHIN:
        problems.append(
            f"{repository} has not released since {latest_ref} on {published}"
        )
    return latest_ref


def _check_review(
    github: GitHub, entry: dict[str, Any], problems: list[str]
) -> dict[str, bytes | None]:
    """Check that what the review read is still there, as it was read.

    Return the files at the reviewed release, to compare the latest one with.
    """
    repository = entry_repository(entry)
    reviewed_ref = entry["reviewed"]["ref"]
    hashes = recorded_hashes(entry)
    cited = citations(entry)

    if repository == CORE and not CORE_RELEASE.match(reviewed_ref):
        problems.append(
            f"the review reads {reviewed_ref}, not a release of Home Assistant"
        )

    problems.extend(
        f"the evidence cites {citation.file}, the review has no hash for it"
        for citation in cited
        if citation.file not in hashes
    )

    folder = integration_path(github, repository, reviewed_ref, entry["domain"])
    reviewed_files: dict[str, bytes | None] = {}
    for path, recorded in hashes.items():
        content = github.raw(repository, reviewed_ref, folder + path)
        reviewed_files[path] = content
        if content is None:
            problems.append(f"{path} is not there at the reviewed {reviewed_ref}")
        elif sha256(content) != recorded:
            problems.append(
                f"{path} at {reviewed_ref} is not the file that was reviewed"
            )

    for citation in cited:
        content = reviewed_files.get(citation.file)
        if content is None:
            continue
        length = len(content.splitlines())
        if citation.last_line > length:
            problems.append(
                f"the evidence cites {citation.file}:{citation.last_line}, "
                f"it has {length} lines at {reviewed_ref}"
            )
    return reviewed_files


def _check_latest(
    github: GitHub,
    entry: dict[str, Any],
    latest_ref: str,
    reviewed_files: dict[str, bytes | None],
    problems: list[str],
) -> Change | None:
    """Check the latest release, and return what changed since the review."""
    domain = entry["domain"]
    repository = entry_repository(entry)
    folder = integration_path(github, repository, latest_ref, domain)
    _check_manifest(github, entry, latest_ref, folder, problems)

    diffs: dict[str, str] = {}
    latest_hashes: dict[str, str] = {}
    latest_files: dict[str, bytes | None] = {}
    for path, recorded in recorded_hashes(entry).items():
        content = github.raw(repository, latest_ref, folder + path)
        latest_files[path] = content
        latest_hashes[path] = sha256(content) if content is not None else "gone"
        if content is None and path in REVIEWED_FILES:
            problems.append(f"{path} is not there at {latest_ref}")
        if latest_hashes[path] != recorded:
            diffs[path] = unified_diff(path, reviewed_files.get(path), content)

    if (library := _check_library(github, entry, latest_ref, problems)) is not None:
        diffs[INFRARED_LIBRARY], latest_hashes[INFRARED_LIBRARY] = library

    # A manifest that only moved on in harmless keys is no change on its own.
    # Next to another change it stays in, diff and all: its lines may have
    # moved under the evidence, and the reviewer records its new hash too.
    if list(diffs) == ["manifest.json"] and harmless_manifest_change(
        reviewed_files.get("manifest.json"), latest_files.get("manifest.json")
    ):
        return None

    if not diffs:
        return None
    return Change(
        domain,
        repository,
        entry["reviewed"]["ref"],
        latest_ref,
        diffs,
        latest_hashes,
    )


def harmless_manifest_change(reviewed: bytes | None, latest: bytes | None) -> bool:
    """Return whether a manifest changed only in keys that cannot matter to discovery.

    The parsed content counts, not the text: a key that moved or a newline at
    the end is no change either. A manifest that is gone or does not parse is
    never harmless.
    """
    try:
        before = json.loads(reviewed) if reviewed is not None else None
        after = json.loads(latest) if latest is not None else None
    except ValueError:
        return False
    if not isinstance(before, dict) or not isinstance(after, dict):
        return False

    # Compared as JSON, not as Python: there a key set to null is a key that
    # is not there, and `true` equals `1`.
    changed = {
        key
        for key in before.keys() | after.keys()
        if key not in before
        or key not in after
        or json.dumps(before[key], sort_keys=True)
        != json.dumps(after[key], sort_keys=True)
    }
    return changed <= HARMLESS_MANIFEST_KEYS


def _check_manifest(
    github: GitHub,
    entry: dict[str, Any],
    latest_ref: str,
    folder: str,
    problems: list[str],
) -> None:
    """Check the latest release still has the integration, with a config flow."""
    domain = entry["domain"]
    manifest = github.raw(entry_repository(entry), latest_ref, folder + "manifest.json")
    try:
        parsed = json.loads(manifest) if manifest is not None else {}
    except ValueError:
        parsed = {}

    if not isinstance(parsed, dict) or not parsed:
        problems.append(f"{latest_ref} has no readable manifest.json")
    elif parsed.get("domain") != domain:
        problems.append(f"{latest_ref} is for the domain {parsed.get('domain')!r}")
    elif not parsed.get("config_flow"):
        problems.append(f"{latest_ref} has no config flow")


def _check_library(
    github: GitHub, entry: dict[str, Any], latest_ref: str, problems: list[str]
) -> tuple[str, str] | None:
    """Return the diff and version of the library, when a rule's tables moved.

    Only for a rule that reads code tables: a frame rule takes what the
    integration's own decoder takes, and that is in the files hashed already.
    """
    if not any(rule.get("match", {}).get("codes") for rule in entry["rules"]):
        return None

    reviewed_ref = entry["reviewed"]["ref"]
    reviewed = library_version(github, reviewed_ref)
    latest = library_version(github, latest_ref)

    # No pin to read is no version to compare, and not a change to file
    # with "None" in it either. Something for a person to look at.
    for ref, version in ((reviewed_ref, reviewed), (latest_ref, latest)):
        if version is None:
            problems.append(f"Home Assistant {ref} pins no {INFRARED_LIBRARY}")
    if reviewed is None or latest is None or reviewed == latest:
        return None

    diff = f"-{INFRARED_LIBRARY}=={reviewed}\n+{INFRARED_LIBRARY}=={latest}\n"
    return diff, str(latest)


def library_version(github: GitHub, ref: str) -> str | None:
    """Return the version of the library Home Assistant pins at a release."""
    manifest = github.raw(CORE, ref, INFRARED_MANIFEST)
    try:
        requirements = json.loads(manifest)["requirements"] if manifest else []
    except ValueError, KeyError, TypeError:
        return None

    prefix = f"{INFRARED_LIBRARY}=="
    return next(
        (
            each.removeprefix(prefix)
            for each in requirements
            if isinstance(each, str) and each.startswith(prefix)
        ),
        None,
    )


def issue_title(change: Change) -> str:
    """Return the title of the issue for a change."""
    return ISSUE_TITLE.format(
        domain=change.domain, old=change.old_ref, new=change.new_ref
    )


def issue_body(change: Change, spook: str, earlier: Sequence[str] = ()) -> str:
    """Return the issue for a change, as it is filed.

    `earlier` are the change markers of an issue this one moves on from. They
    stay, so a change it already had is never filed again, also when upstream
    pulls the newer release and the older change is the latest one again.
    """
    compare = (
        f"https://github.com/{change.repository}/compare/"
        f"{urllib.parse.quote(change.old_ref)}...{urllib.parse.quote(change.new_ref)}"
    )
    entry = (
        f"https://github.com/{spook}/blob/main/custom_components/spook/discovery/"
        f"catalog/{change.domain}.json"
    )
    changed = "\n".join(f"- `{path}`" for path in change.diffs)

    new_reviewed = {
        "ref": change.new_ref,
        **{
            key: change.hashes[path]
            for path, key in REVIEWED_FILES.items()
            if change.hashes.get(path, "gone") != "gone"
        },
    }
    others = {
        path: value
        for path, value in change.hashes.items()
        if path not in REVIEWED_FILES and path != INFRARED_LIBRARY and value != "gone"
    }
    if others:
        new_reviewed["other_files_sha256"] = others

    header = [
        MARKER.format(domain=change.domain),
        *earlier,
        CHANGE_MARKER.format(
            domain=change.domain, ref=change.new_ref, digest=change.digest
        ),
    ]
    head = (
        "\n".join(header)
        + f"""
[`{change.repository}`](https://github.com/{change.repository}) released {change.new_ref}. Spook's [catalog entry for `{change.domain}`]({entry}) was reviewed at {change.old_ref}, and files that review rests on changed since:

{changed}

The entry keeps working in the meantime. A rule that was exact for the device still is; at worst the integration's own flow now turns the device away, and Spook passes that on.

**To do:** read the change against the rules of the entry ([compare {change.old_ref}...{change.new_ref}]({compare})). Still right? Update `reviewed`: the ref, the hashes below, the date, and the evidence lines if they moved. Not right anymore? Take the rule out first, ask questions after.

```json
{json.dumps(new_reviewed, indent=2)}
```
"""
    )

    sections = [
        f"\n<details><summary><code>{path}</code></summary>\n\n"
        f"{fence(diff)}diff\n{diff}{fence(diff)}\n\n</details>\n"
        for path, diff in change.diffs.items()
    ]
    body = head + "".join(sections)
    if len(body) > BODY_LIMIT:
        body = head + "\nThe diff is too long for an issue, the compare link has it.\n"
    return body


def fence(content: str) -> str:
    """Return a code fence that upstream content cannot close.

    The diff is upstream's text. With a fence of three backticks, a line of
    three backticks in it would end the code block, and whatever follows
    would render as part of the issue.
    """
    longest = max((len(run) for run in re.findall(r"`+", content)), default=0)
    return "`" * max(3, longest + 1)


def markers(issue: dict[str, Any]) -> list[str]:
    """Return the markers of an issue: the lines it starts with, which the check wrote.

    Never the rest of the body. That holds upstream's diff, and a marker in
    there would let upstream decide which change counts as filed.
    """
    found: list[str] = []
    for line in (issue.get("body") or "").splitlines():
        if not line.startswith(MARKER_START):
            break
        found.append(line)
    return found


def file_issue(
    github: GitHub,
    spook: str,
    change: Change,
    filed: list[dict[str, Any]],
    *,
    dry_run: bool,
) -> str:
    """File the issue for a change, unless one has it already.

    A closed issue for the same change counts too: somebody decided on it,
    and the next night should not ask again.
    """
    title = issue_title(change)
    body = issue_body(change, spook)
    marker = MARKER.format(domain=change.domain)
    change_marker = CHANGE_MARKER.format(
        domain=change.domain, ref=change.new_ref, digest=change.digest
    )

    decided = next(
        (issue for issue in filed if change_marker in markers(issue)),
        None,
    )
    if decided is not None:
        return f"{change.domain}: #{decided['number']} has this change already"

    existing = next(
        (
            issue
            for issue in filed
            if issue.get("state") == "open" and marker in markers(issue)
        ),
        None,
    )

    if existing is not None:
        earlier = [
            line for line in markers(existing) if line.startswith(CHANGE_MARKER_START)
        ]
        body = issue_body(change, spook, earlier)
        if not dry_run:
            github.update_issue(spook, existing["number"], title, body)
        return f"{change.domain}: moved #{existing['number']} on to {change.new_ref}"

    if dry_run:
        return f"{change.domain}: would open an issue"

    created = github.create_issue(spook, title, body)
    return f"{change.domain}: opened #{created.get('number')}"


def load_entries(catalog: Path) -> list[dict[str, Any]]:
    """Return the entries of the catalog, as their files say."""
    return [
        json.loads(path.read_text(encoding="utf-8"))
        for path in sorted(catalog.glob("*.json"))
    ]


def _file_changes(
    github: GitHub, changes: list[Change], args: argparse.Namespace
) -> list[str]:
    """File an issue per change, and return a report line for each."""
    filed = github.filed_issues(args.repository) if changes else []
    lines: list[str] = []
    for change in changes:
        line = file_issue(
            github, args.repository, change, filed, dry_run=not args.file_issues
        )
        lines.append(f"- {line}")
        if args.print_issues:
            title = issue_title(change)
            sys.stdout.write(f"# {title}\n\n{issue_body(change, args.repository)}\n")
    return lines


def annotation(text: str) -> str:
    """Return text as GitHub Actions reads it in a workflow command, on one line.

    A problem can quote upstream. A line break in it would start a line of
    its own, and the runner reads a line starting with `::` as a command.
    """
    return text.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def code_span(text: str) -> str:
    """Return text as inline code, for the Markdown of the step summary.

    A problem can quote upstream, and Markdown would turn a link in it into
    one somebody can select. Code renders it as it is. The backticks around
    it outnumber any run of backticks inside, so the text cannot close it.
    """
    longest = max((len(run) for run in re.findall(r"`+", text)), default=0)
    ticks = "`" * (longest + 1)
    return f"{ticks} {text} {ticks}"


def _report_problems(results: list[Result], report: list[str]) -> bool:
    """Add every entry to the report, and return whether one is below the bar."""
    failed = False
    for result in results:
        if not result.problems and result.change is None:
            report.append(f"- {result.domain}: current, and clears the trust bar")
        for problem in result.problems:
            failed = True
            report.append(
                f"- {result.domain}: **below the trust bar**, {code_span(problem)}"
            )
            sys.stdout.write(
                f"::error title=Discovery catalog: {result.domain}::"
                f"{annotation(problem)}\n"
            )
    return failed


def main(argv: list[str] | None = None) -> int:
    """Check the catalog, file issues for changes, and fail on the trust bar."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--catalog", type=Path, default=CATALOG)
    parser.add_argument(
        "--file-issues",
        action="store_true",
        help="open and update issues; without it, print what would be filed",
    )
    parser.add_argument(
        "--print-issues",
        action="store_true",
        help="print the body of every issue it would file or update",
    )
    parser.add_argument(
        "--repository",
        default=os.environ.get("GITHUB_REPOSITORY", "frenck/spook"),
        help="where the issues go",
    )
    args = parser.parse_args(argv)

    github = GitHub(os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN"))
    upstream = read_upstream(github)
    today = dt.datetime.now(dt.UTC).date()
    results = [
        check_entry(github, upstream, entry, today)
        for entry in load_entries(args.catalog)
    ]

    changes = [result.change for result in results if result.change is not None]
    report = ["## Discovery catalog", ""]
    report.extend(_file_changes(github, changes, args))
    failed = _report_problems(results, report)
    summary = "\n".join(report) + "\n"
    sys.stdout.write(summary)
    if summary_file := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary_file).open("a", encoding="utf-8") as handle:
            handle.write(summary)

    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
