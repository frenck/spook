import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file: string) =>
  readFileSync(new URL("../" + file, import.meta.url), "utf8");
const manifest = JSON.parse(read("package.json"));
const steps = manifest.contributes.walkthroughs[0].steps;
for (const language of [
  "en",
  "de",
  "es",
  "fr",
  "it",
  "ja",
  "nl",
  "pt-br",
  "zh-cn",
]) {
  test(`walkthrough renders bundled markdown in ${language}`, () => {
    const suffix = language === "en" ? "" : "." + language;
    const messages = JSON.parse(read(`package.nls${suffix}.json`));
    for (const id of ["open", "edit", "save"]) {
      const step = steps.find((s: { id: string }) => s.id === id);
      assert.equal(step.media.markdown, `%walkthrough.${id}.markdown%`);
      const file = messages[step.media.markdown.slice(1, -1)];
      assert.equal(file, `media/walkthrough/${id}${suffix}.md`);
      const markdown = read(file);
      const source = read(`media/walkthrough/${id}.md`);
      if (language !== "en") assert.notEqual(markdown, source);
      for (const token of source.match(
        /```yaml[\s\S]*?```|`[^`]+`|\]\([^)]+\)/g,
      ) ?? [])
        assert.ok(markdown.includes(token), token);
    }
  });
}
