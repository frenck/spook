import assert from "node:assert/strict";
import test from "node:test";

import { fakeHome } from "../configuration-folder/home.ts";
import {
  folderRows,
  largeFolders,
  openWindow,
  searchConfigurationFolder,
} from "../configuration-folder/vscode.ts";

const line = (path: string, preview = "lamp: on") => ({
  path,
  line: 0,
  start: 0,
  end: 4,
  preview,
});

test("the home searches its files, and unsaved text here counts instead of the file", async () => {
  const server = fakeHome({ "a.yaml": "lamp: on\n", "b.yaml": "lamp: on\n" });
  const found = [line("a.yaml"), line("b.yaml")];
  server.answers.search = () => ({ matches: found, cut: false, unread: 0 });
  const view = openWindow(server);
  view.open("b.yaml", "fan: on\nlamp: off\n", true);
  view.open("c.yaml", "no such word\n", true);

  const result = await searchConfigurationFolder(
    view.context,
    view.remote,
    "lamp",
    [],
  );
  assert.deepEqual(
    result.matches.map(({ path, line, preview }) => [path, line, preview]),
    [
      ["b.yaml", 1, "lamp: off"],
      ["a.yaml", 0, "lamp: on"],
    ],
  );
  assert.equal(result.failed, undefined);
});

test("an unsaved file with more than fits says so", async () => {
  const server = fakeHome({ "b.yaml": "lamp: on\n" });
  server.answers.search = () => ({ matches: [], cut: false, unread: 0 });
  for (const count of [0, 50, 51]) {
    const view = openWindow(server);
    view.open("b.yaml", "lamp\n".repeat(count), true);
    const { context, remote } = view;
    const result = await searchConfigurationFolder(context, remote, "lamp", []);
    assert.equal(result.matches.length, Math.min(count, 50));
    assert.equal(result.cut, count > 50);
  }
});

test("a folder that is left out stays out, also with unsaved text in it", async () => {
  const server = fakeHome({ "www/a.js": "lamp\n" });
  const view = openWindow(server);
  view.open("www/a.js", "lamp lamp\n", true);
  const search = () =>
    searchConfigurationFolder(view.context, view.remote, "lamp", largeFolders);
  assert.deepEqual((await search()).matches, []);
  assert.deepEqual(server.sent("search")[0].fields.skip, largeFolders);
});

test("a search the home refuses is a failure, and not an empty answer", async () => {
  const server = fakeHome();
  server.answers.search = () => ({ refused: "busy" });
  const { context, remote } = openWindow(server);
  const result = await searchConfigurationFolder(context, remote, "lamp", []);
  assert.equal(result.failed, true);
});

test("the matches of one file are under its name", () => {
  const rows = folderRows([line("a.yaml"), line("a.yaml"), line("b.yaml")]);
  assert.deepEqual(
    rows.map(({ label }) => label),
    ["a.yaml", "lamp: on", "lamp: on", "b.yaml", "lamp: on"],
  );
});
