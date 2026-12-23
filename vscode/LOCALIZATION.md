# Translating the VS Code extension

Run the commands below from the vscode directory. English is the source language. Use the same Home Assistant terminology as the website. Check the hand-maintained glossary and style guide in the [translation corpus](../documentation/translations/corpus/) first. The VS Code locales pt-br and zh-cn correspond to pt-BR and zh-Hans there.

## Runtime messages

Use a complete English sentence in `t("Open {0}", name)`. Leave identifiers, user content and YAML syntax unchanged. Use `htmlText` in HTML and `scriptValue` for values embedded in scripts. Use `countText(n, "{0} item", "{0} items")` for counts. It selects a form with Intl.PluralRules and formats the number in the editor language.

1. Run `npm run l10n:check` to locate untranslated prompts, titles, tooltips and missing literal keys.
2. Run `mkdir -p /tmp/spook-strings` and `npm run --silent l10n:pending > /tmp/spook-strings/en.json`. Check the result. Add any keys selected indirectly from tables or server diagnostics. The scanner can only extract literals. Add tests for these indirect lookups.
3. Put de.json, es.json, fr.json, it.json, ja.json, nl.json, pt-br.json and zh-cn.json alongside en.json. Each file maps the same English keys to translated values. Preserve placeholders and codicons. Check words such as “View” and “Run” in context.
4. Run `npm run l10n:merge -- /tmp/spook-strings`. The merge checks every file before writing. It refuses to overwrite a different translation. To correct existing wording, edit the affected extension catalogs directly and review the diff.
5. For a locale that needs extra plural categories, add the plural key with a suffix such as `{0} items#few` in that locale's runtime catalog. The supported suffixes are zero, two, few and many when the locale uses them. Without a matching key the plural form is used.
6. Run `npm test`. When changing an English message, search for the old key and remove it from each catalog once its last use is gone. Run `npm run --silent l10n:unused` to review possible leftovers. It checks TypeScript literals, JSON tables and English integration messages. Composed labels and diagnostics from Python can still appear in the report, so verify each candidate before removing it. Tests reject unused or missing manifest keys.

## Manifest and walkthroughs

Use a stable key in package.nls.json and all localized counterparts for commands, settings and walkthroughs. Reference it as `%key%` in package.json. Update each translated walkthrough in media/walkthrough when its English page changes. Keep command links and media references intact.

## Verification

Run `npx --no-install playwright install chromium --only-shell` and `node test/activation/localized-layout.mjs` to check narrow and wide layouts. Run `node test/activation/panel-zoom.mjs` to check every panel in German and Chinese with the room it has at 200%, in light, dark and both high contrast themes. Run `npm run build`, `npm run package -- --out dist/spook.vsix` and `node test/activation/locales.mjs` to exercise the packaged extension across language changes in one isolated VS Code profile. Pass one or more locale codes to the last command to limit the run. Linux runners without a display use `xvfb-run -a`.

Run `node test/activation/web/locales.mjs` to check the Dutch Welcome tab in a web worker, and `node test/activation/web/practice.mjs` to go through the practice hallway without a home. The test supplies the workbench language because test-web has no language pack installed. Studio checks the Dutch entity picker against a connected test home in the activation suite. The layout tests check keyboard navigation and accessible names in Chromium. A manual screen reader pass is still useful for announcement order and timing.
