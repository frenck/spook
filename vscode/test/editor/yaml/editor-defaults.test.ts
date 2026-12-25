import assert from "node:assert/strict";
import test from "node:test";

import manifest from "../../../package.json" with { type: "json" };

// VS Code sets these for its own YAML language. Spook has a language of its
// own, which would silently go without them.
test("Home Assistant YAML opens suggestions while typing, like plain YAML", () => {
  const defaults = manifest.contributes.configurationDefaults["[spook-yaml]"];
  // To VS Code, every word in YAML is a string.
  assert.equal(defaults["editor.quickSuggestions"].strings, "on");
  assert.equal(defaults["editor.quickSuggestions"].comments, "off");
  assert.equal(defaults["editor.tabSize"], 2);
  assert.equal(defaults["editor.insertSpaces"], true);
  assert.equal(defaults["diffEditor.ignoreTrimWhitespace"], false);
  // Otherwise Enter could turn half a name into another word of the file.
  assert.equal(defaults["editor.wordBasedSuggestions"], "off");
});
