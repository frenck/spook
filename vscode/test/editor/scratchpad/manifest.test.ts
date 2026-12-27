import assert from "node:assert/strict";
import { matchesGlob } from "node:path";
import test from "node:test";

import manifest from "../../../package.json" with { type: "json" };
import {
  scratchPath,
  scratchScheme,
} from "../../../src/editor/scratchpad/address.ts";
import { isJinjaFile } from "../../../src/editor/templates/source.ts";
import { applies } from "../when.ts";

const { languages, configurationDefaults, menus } = manifest.contributes;

test("a scratch has a language of its own that saves by itself", () => {
  const language = languages.find(({ id }) => id === "spook-scratch");
  const [pattern] = language?.filenamePatterns ?? [];
  for (const name of ["Scratch", "Living/room 照明", "Lights (2)"]) {
    const path = scratchPath(name);
    assert.ok(matchesGlob(path, pattern), path);
    assert.ok(isJinjaFile(path), path);
  }
  // Only a real file with macros keeps the way somebody saves files.
  assert.ok(!matchesGlob("/config/custom_templates/a.jinja", pattern));

  // Closing a tab never asks while a save is a moment away.
  const defaults = configurationDefaults["[spook-scratch]"];
  assert.equal(defaults["files.autoSave"], "afterDelay");
  assert.ok(defaults["files.autoSaveDelay"] <= 1000);
  // A text stays as somebody typed it.
  assert.equal(defaults["files.trimTrailingWhitespace"], false);
  assert.equal(defaults["files.insertFinalNewline"], false);
  assert.ok(manifest.activationEvents.includes("onFileSystem:spook-scratch"));
});

test("the commands are where they can do something", () => {
  const offered = (command: string, resourceScheme: string) =>
    menus.commandPalette
      .filter((item) => item.command === "spook." + command)
      .every(({ when }) => applies(when, { resourceScheme }));
  for (const command of ["putItBack", "nameScratch"]) {
    assert.ok(offered(command, scratchScheme), command);
    assert.ok(!offered(command, "spook"), command);
  }
  assert.ok(offered("tryInScratchpad", "spook"));
  assert.ok(!offered("tryInScratchpad", scratchScheme));
  // Writing needs no home.
  for (const command of ["openScratchpad", "scratches"])
    assert.ok(offered(command, "file"), command);
});
