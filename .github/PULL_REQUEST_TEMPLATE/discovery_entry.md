<!--- A new entry for Spook's discovery list, or a rule added to one. -->
<!--- How it works, and what each point below means: https://spook.boo/discovery#adding-a-device-to-the-list -->

## The integration

<!--- Its name, its repository, and the device it is made for. -->

## What I read

<!--- The release you read, and the lines in its discovery step that decide. -->
<!--- Those lines go in `evidence`, as file:line, so the nightly check can find them again. -->

## The rules

<!--- Per rule: the protocol, the class, and why. -->

## Checklist

<!--- Put an `x` in every box. An entry that cannot tick one does not go in, and that is fine. -->

### The trust bar

- [ ] The integration is in the Marketplace's own catalog (`hacs/default`), not a custom repository, and not removed from it.
- [ ] Its repository is not archived, and it had a release in the last twelve months.
- [ ] It sets up with a config flow.
- [ ] Home Assistant has no integration with the same name, and none that already finds this device.

### The rules

- [ ] Every rule is class (a), the matcher alone is exact, or class (b), the matcher plus a passive check on the announcement is exact. Nothing that needs a connection to the device (c), nothing that is not safe (d).
- [ ] No rule is looser than the integration's own discovery. Stricter is fine.
- [ ] A rule from the integration's manifest that I could not stand behind is left out, with the reason in `left_out`.
- [ ] When another entry takes the same device, each clears the bar on its own, and the pair is in `SHARED_MATCHES` in `tests/discovery/test_catalog.py`.
- [ ] When the entry has `"card": "integration"`, its evidence quotes the lines where the integration's own discovery takes one device and turns away the rest.

### The review

- [ ] `reviewed` holds the latest release I read, the SHA-256 of its `manifest.json` and `config_flow.py`, today's date and my GitHub name.
- [ ] Every other file the evidence cites has its hash in `reviewed.other_files_sha256`.
- [ ] `reviewed.evidence` and each rule's `evidence` point at the lines that decide, as `file:line`.

### The fixtures

- [ ] Every rule matches a fixture in `tests/discovery/fixtures/<domain>/matches.json`: the device as it really announces itself, with an `about` that says where it comes from.
- [ ] `look_alikes.json` next to it holds at least one announcement that must not match: the closest thing on a network that is not this device.
- [ ] Every check in `require` has a look-alike of its own, one that passes the rest of its rule and that only this check turns away.

### The checks

- [ ] `uv run pytest tests/discovery` passes.
- [ ] The Discovery catalog check on this pull request passes. Locally: `GH_TOKEN=$(gh auth token) python3 script/check_discovery_catalog.py`.
- [ ] The device table on the discovery page lists the device.
