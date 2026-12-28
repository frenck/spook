# Spook

Spook is a custom integration for Home Assistant: repairs, actions, triggers, conditions and helpers on top of what Home Assistant ships.
The integration lives in `custom_components/spook/`, its tests in `tests/`.
The website (<https://spook.boo>) lives in `documentation/`: Nuxt, Nuxt UI and Nuxt Content.
Spook's frontends live in `frontend/`: the dashboard bundle (Lit) and the panel (Vue and Nuxt UI). See `frontend/README.md`.

## Commands

The integration uses [uv](https://docs.astral.sh/uv/). From the repository root:

- `uv sync`: install everything.
- `uv run pytest`: run the tests.
- `uv run ruff check .` and `uv run ruff format .`: lint and format.
- `uv run prek run pylint --all-files`: pylint.
- `uv run prek run --all-files`: every hook in `.pre-commit-config.yaml`.
- `uv run zizmor .github/workflows/`: check the workflows.
- `uv run python script/reader_differential.py <base> .`: compare what the template readers say on another checkout (like one of main) and this one. CI runs it on every pull request that touches the template readers or what they lean on.
- `uv run python script/formatter_differential.py --docs <home-assistant.io checkout>`: format every template of the tests (and the documentation) and render each before and after. After changing the template formatter, it must say zero failures.
- `uv run python script/dry_run_agreement.py --docs <home-assistant.io checkout>`: walk every automation and script of the tests (and the documentation), and run each for real in a home of its own. Then the same for a thousand made up ones (`--programs`). After changing the dry run, it must say zero failures. It also counts where the walk cannot tell.
- `uv run python script/blueprint_agreement.py --docs <home-assistant.io checkout>`: make a blueprint of every automation and script of the tests (and the documentation) with the VS Code extension, let Home Assistant fill it in again, and compare. After changing how it makes a blueprint, it must say zero failures. Needs `npm ci` in `vscode/`.
- `uv run python script/dashboard_change_agreement.py`: make up changes to dashboards, let the live dashboard of the VS Code extension write them, and hold the YAML against the loader of Home Assistant. After changing how it writes YAML, it must say zero failures. Needs `npm ci` in `vscode/`.
- `uv run python script/move_modules.py rewrite`: after rebasing a branch from before the move into packages, point its imports at where the modules are now. `check` lists what still names an old place; a test fails on it.
- `uv run python script/generate_skill.py`: rebuild the agent skill references after adding or changing an action, trigger, condition, repair or dashboard element. When to use a dashboard element, and what its options take, is in `script/skill/cards.yaml`. A test fails when they are stale.
- `uv run python script/home_assistant_pins.py`, then `uv lock`: pin the libraries of the tests at the versions Home Assistant ships, after a new `pytest-homeassistant`. A test fails when they are off.
- `python3 design/icons/icons.py`: rebuild the `spook:` icons after changing them. A test fails when they are stale, or a drawing breaks a rule. `icons.py have <name>...` says whether a name is taken, `icons.py sheet <batch>` writes the contact sheet of what a branch drew. See `design/icons/README.md`.
- `gh actions-lock --no-narrow`: lock the actions the workflows use, after changing a `uses:` line. Commit `.github/workflows/actions.lock` with the change. Install it with `gh extension install github/gh-actions-lock`.

The website, from `documentation/`:

- `npm ci`: install.
- `npm run dev`: local site on `http://localhost:3000`.
- `npm run build`: the build CI runs.

The frontends, from `frontend/`:

- `npm ci`: install.
- `npm run lint`, `npm run typecheck`, `npm run test`: what CI runs, with `npm run build` and `npm run size`.
- `npm run build`: build both into `custom_components/spook/static/`, which git ignores.
- `npm run home-assistant`: a Home Assistant in Docker with Spook from this checkout, on `http://127.0.0.1:18125`.

The VS Code extension, from `vscode/`:

- `npm ci`: install.
- `npm run lint`, `npm run unused`, `npm test`: what CI runs. `npm run format` fixes what it can.

## Rules

- A new module goes in the package of what it is about (`custom_components/spook/<package>/`), its test in `tests/<package>/test_<module>.py`. The root holds only what Home Assistant loads by name. `tests/test_layout.py` enforces it. To move modules, list them in `MOVES` of `script/move_modules.py` and run it.
- English is the source. People edit `documentation/content/` and `documentation/locales/en.json`, nothing else of the website's text.
- Headings on documentation pages are a contract: their anchors are linked from the integration and from other sites. Do not rename an existing heading.
- `custom_components/spook/translations/en.json` is the only translation file of the integration edited by hand. Weblate owns the other languages.
- Write "Home Assistant" in full.
- A new icon for the `spook:` set follows `design/icons/README.md`: in the folder of its family, which is its group in the icon browser on the website, and on a contact sheet of its batch. On a conflict in a generated file of the set, take either side and run `python3 design/icons/icons.py` again.
- A new npm dependency in `frontend/` is asked for first. The naming rules in `frontend/README.md` are forever once shipped.
- A difference in what the template readers say is a bug until shown otherwise. A meant one goes in `script/reader_differential_expected.jsonl` (`--write-expected` writes it), with the reason in the pull request. A line left from an earlier pull request is removed.
- Do not edit `.github/workflows/actions.lock` by hand. Always run `gh actions-lock` with `--no-narrow`: without it, the branch pins like `@<sha> # main` become plain branches again. On a merge conflict, take the lockfile from `main` and run it again.

## Website translations

The website is machine-translated. Three directories, three rules:

- `documentation/translations/output/`: _generated_. Never edit a file in it, not even to fix a typo. The next pipeline run overwrites it.
- `documentation/translations/corpus/`: hand-edited. The style guides, glossaries and corrections the translator works from. A translation improvement goes here. The exception: files named `glossary.generated.yml` are generated too, leave them alone.
- `documentation/translations/pipeline/`: the scripts that turn English plus corpus into output.

A translation is wrong? Fix the English source or the corpus, and let the pipeline regenerate the output.

CI enforces this. A pull request that touches `documentation/translations/output/` without a change in `documentation/content/`, `documentation/locales/`, `documentation/translations/corpus/` or `documentation/translations/pipeline/` fails. The exception is a page catching up: its English page changed on `main` after its translation was last made. Run the same check locally:

```bash
documentation/translations/pipeline/check-output-untouched.sh origin/main
```

People who spot a translation problem report it with the form: <https://github.com/frenck/spook/issues/new?template=translation.yml>
