# SVG files the icon cleaner is tested on

Real files, as people bring them, for `custom_components/spook/icons/cleaning.py`.
`tests/icons/test_cleaning.py` cleans every one and checks it against
`expected.json`: what was changed or guessed, or why it was refused. Whatever
the cleaner writes, `parse_icon` has to read back.

A file added here needs its line in `expected.json`. Look at what came out
first, then write it down: the expectations pin behaviour that a person
checked, not whatever the cleaner did that day.

## `iconify/`

Downloaded from the Iconify API (`https://api.iconify.design/<set>/<name>.svg`),
as the panel will in phase 4c. The prefix in the file name is the set.

| Set                                 | Licence    |
| ----------------------------------- | ---------- |
| `bi` Bootstrap Icons                | MIT        |
| `carbon` Carbon                     | Apache 2.0 |
| `fa6-solid` Font Awesome 6          | CC BY 4.0  |
| `fluent` Fluent UI System Icons     | MIT        |
| `fluent-emoji-flat` Fluent Emoji    | MIT        |
| `game-icons` Game Icons             | CC BY 3.0  |
| `heroicons` Heroicons               | MIT        |
| `iconoir` Iconoir                   | MIT        |
| `line-md` Material Line Icons       | MIT        |
| `lucide` Lucide                     | ISC        |
| `material-symbols` Material Symbols | Apache 2.0 |
| `mdi` Material Design Icons         | Apache 2.0 |
| `mingcute` MingCute                 | Apache 2.0 |
| `noto` Noto Emoji                   | Apache 2.0 |
| `ph` Phosphor                       | MIT        |
| `ri` Remix Icon                     | Apache 2.0 |
| `simple-icons` Simple Icons         | CC0 1.0    |
| `solar` Solar                       | CC BY 4.0  |
| `tabler` Tabler Icons               | MIT        |
| `twemoji` Twitter Emoji             | CC BY 4.0  |

## `exports/`

Files straight out of an editor, with everything the editor writes.

- `figma-fluent-*`: exported from Figma, from the repositories of Microsoft's
  [Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons)
  and [Fluent Emoji](https://github.com/microsoft/fluentui-emoji), both MIT.
- `*-mdi-<number>-*`: contributions on the tracker of
  [Material Design Icons](https://github.com/Templarian/MaterialDesign), from
  the issue with that number. Exported from Adobe Illustrator, Inkscape and
  SVG-Edit, or written by hand, like the one without a namespace.

## `broken/`

Written for these tests: files that are no icon, or are out to do harm. A
truncated download, an empty file, a picture and a web page with an `.svg`
name, XML bombs, scripts, links to elsewhere, text, a stylesheet that imports.
A file too big and one too detailed are made by the tests themselves.
