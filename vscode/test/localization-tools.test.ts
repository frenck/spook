import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("the scanner catches hardcoded titles, tooltips and computed messages", (ctx) => {
  const cwd = mkdtempSync(join(tmpdir(), "spook-scanner-"));
  ctx.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "src"));
  mkdirSync(join(cwd, "l10n"));
  writeFileSync(join(cwd, "l10n/bundle.l10n.json"), "{}");
  writeFileSync(
    join(cwd, "src/sample.ts"),
    [
      'show({title: "Search " + home, tooltip: ok ? "Ready" : t("Pending")});',
      "item.tooltip = `${home} is unavailable`;",
      'show({label:"Choose target", description:"Search in files", detail:"Local changes"});',
      'new DocumentDropEdit(value, "Insert entity");',
      'if (answer === t("Save")) write();',
      'const scope = managed ? "Managed drafts" : "Linked files";',
      'const title = scope + " · " + home;',
      "show({ title });",
      'const pane = "Repair details"; window.createWebviewPanel("id",pane);',
      'const hint = "Fix configuration"; new CodeAction(hint);',
      'const caption = "Tree caption"; new TreeItem(caption);',
      'const hidden = "Shadowed string"; function f(hidden:string) {show({title:hidden})}',
      "const circular = circular; show({title:circular});",
      'const key = "Indirect key"; t(key);',
      't("New " + kind);',
      "t(`Use ${name}`);",
      'window.setStatusBarMessage("$(check) Saved", 1000);',
      'countText(size, "{0} item", "{0} items");',
    ].join("\n"),
  );
  const scan = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../script/localization.mjs", import.meta.url)),
        ...args,
      ],
      { cwd, encoding: "utf8" },
    );
  writeFileSync(
    join(cwd, "l10n/bundle.l10n.json"),
    JSON.stringify({ Ready: "Ready", "Old title": "Old title" }),
  );
  assert.deepEqual(JSON.parse(scan("--unused").stdout), ["Old title"]);
  writeFileSync(join(cwd, "l10n/bundle.l10n.json"), "{}");
  const result = scan();
  assert.equal(result.status, 1);
  for (const text of [
    "Search",
    "Ready",
    "is unavailable",
    "Saved",
    "Choose target",
    "Search in files",
    "Local changes",
    "Insert entity",
    "stable identifiers",
    "Managed drafts",
    "Linked files",
    "Repair details",
    "Fix configuration",
    "Tree caption",
  ])
    assert.ok(result.stderr.includes(text), text);
  assert.doesNotMatch(result.stderr, /Shadowed string/);
  assert.equal(result.stderr.match(/use placeholders/g)?.length, 2);
  assert.deepEqual(Object.keys(JSON.parse(scan("--extract").stdout)), [
    "Indirect key",
    "Pending",
    "Save",
    "{0} item",
    "{0} items",
  ]);
});

test("incomplete translation batches leave every catalog unchanged", (ctx) => {
  const cwd = mkdtempSync(join(tmpdir(), "spook-catalog-"));
  ctx.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "l10n"));
  for (const lang of ["", ".nl"])
    writeFileSync(join(cwd, "l10n/bundle.l10n" + lang + ".json"), "{}");
  writeFileSync(
    join(cwd, "en.json"),
    JSON.stringify({ "Open {0}": "Open {0}" }),
  );
  writeFileSync(join(cwd, "nl.json"), JSON.stringify({ "Open {0}": "Openen" }));
  const merge = () =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("../script/catalogs.mjs", import.meta.url)),
        "merge",
        cwd,
      ],
      { cwd, encoding: "utf8" },
    );
  assert.match(merge().stderr, /placeholders/);
  assert.equal(readFileSync(join(cwd, "l10n/bundle.l10n.json"), "utf8"), "{}");
  writeFileSync(
    join(cwd, "nl.json"),
    JSON.stringify({ "Open {0}": "Open {0}" }),
  );
  assert.equal(merge().status, 0);
  assert.equal(merge().status, 0);
});
