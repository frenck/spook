# Pictures of the README

The pictures of [the README](../../README.md), which is Spook's page in the
Marketplace of Home Assistant, too. They are made from the screenshots of the
website, in the frame the page of the VS Code extension uses.

Install dependencies with `npm ci` in `vscode/`, `documentation/` and
`frontend/`, and install [FFmpeg](https://ffmpeg.org/) for the two that move.
Then, from the root of the repository, run

```sh
(cd vscode && npx --no-install playwright install chromium --only-shell)
node design/readme/pictures.mjs
```

Only want some of them? Name them: `node design/readme/pictures.mjs themes`.

## In other languages

Home Assistant 2027.1 shows the README in the language of whoever reads it, from
`README.<language>.md` in the root of the repository. Without one, it shows the
English one. The pictures of a language are in a directory of its own here, and
themes and icons are shared. To make those of Dutch, run

```sh
README_LANGUAGE=nl node design/readme/pictures.mjs
```

The words follow the style guides in `documentation/translations/corpus/`, and
the names in them are the ones on the screenshots. When you change the English
README, change the others with it.

The README links to them on `main`, so a new picture only shows once it is
merged.
