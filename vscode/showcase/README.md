# VS Code screenshots for spook.boo

Use the same packaged files and standalone code-server 4.146.0 as
[the Studio tests](../CONTRIBUTING.md#test-the-studio-code-server-preview).
Install dependencies with `npm ci` in both `documentation/` and `vscode/`.
From `vscode/`, with `dist/spook.vsix`, `dist/spook.zip` and their matching
`dist/release.json` in place, run

```sh
export SPOOK_CODE_SERVER_ROOT=/absolute/path/to/unpacked/code-server
npx --no-install playwright install chromium --only-shell
LANGUAGES=en,nl,de,es,fr,it,ja,pt-BR,zh-Hans \
  uv run --project .. --frozen --with home-assistant-frontend==20261125.5 \
  --with rf-protocols==4.3.0 node test/activation/studio/screenshots.mjs
```

`dist/spook.zip` has to come from the same checkout as the extension: an
older integration lacks what the configuration files shot needs. To build only
the integration, with the version in `dist/release.json`, from the repository root:

```sh
python3 -c 'import sys; sys.path.insert(0, "script"); import editor_package; editor_package.build_integration("6.1.304")'
```

Omit `LANGUAGES` for English only. Each language gets a loopback-only
Home Assistant with the Studio hallway fixture, without the test
automations and scripts, and with every name from the website's screenshot
seed: the home, the light, the helpers and the automation. It also gets a
hallway dashboard, a package and a macro. Before the editor opens, a motion event at 12 lx runs the hallway
automation once, so there is a real recorded run. The extension
supplies the editor translations. Each theme gets a clean profile.
Playwright checks the colours against the packaged Spook Dark or Spook Light
theme and waits for each localized result before capturing.

The [website screenshot tool](../../documentation/screenshots/README.md)
saves these under
`documentation/public/images/screenshots/<language>/<light|dark>/`:

| Name                        | What it shows                                                                |
| --------------------------- | ---------------------------------------------------------------------------- |
| `vscode-hallway.avif`       | The live check on the light level condition, 12 lx.                          |
| `vscode-brightness.avif`    | The template preview of the brightness, 100.                                 |
| `vscode-sidebar.avif`       | The Home Assistant sidebar beside the open draft.                            |
| `vscode-suggest.avif`       | Typing `hall` as a light target, and the suggestion with its state.          |
| `vscode-run.avif`           | The recorded run of the motion event.                                        |
| `vscode-welcome.avif`       | Welcome to Spook, after connecting.                                          |
| `vscode-window.avif`        | The whole window: the house sidebar and Welcome to Spook, for the home page. |
| `vscode-dashboard.avif`     | The cards Spook suggests after `type:` in the hallway dashboard.             |
| `vscode-live.avif`          | The hallway dashboard beside its YAML, with the card of the light outlined.  |
| `vscode-assistance.avif`    | Spook: AI Assistance… over the hallway automation.                           |
| `vscode-configuration.avif` | The package in Explorer, after Open Configuration Folder.                    |
| `vscode-log.avif`           | The log of Home Assistant, and the card of the automation with an error.     |

The names are in `test/activation/studio/screenshot-names.mjs`. The
website's screenshot report reads them from there. A new shot goes in that
list first: the capture refuses to save one that is not in it.

Studio Code Server has the folder itself, so its command palette leaves out
Open Configuration Folder. For that shot the capture opens a second window,
which signs in to the home like VS Code on any other computer.

code-server has no browser tab, so the live dashboard is from VS Code on the
desktop, in a hidden window. The first run downloads it, like the desktop
tests. Set `SPOOK_CODE_EXECUTABLE` to use one that is there already.

For the log, the hallway automation first runs once with a mistake in it: a
percent sign too many in the brightness. After that, the mistake is gone again.

Set `SPOOK_SHOT_DEBUG` to a PNG path to get a picture of the window when a
step fails.

The listing image in this directory stays untouched. Hovers, the log
and the suggestion include the fixture's current state and timestamps, so
expect a difference between runs.

Inspect the images before publishing. Only the simulated home and editor
should be visible. Never supply a personal profile, home address or token.
