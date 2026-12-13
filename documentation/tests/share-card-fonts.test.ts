import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf-8");

// A font a card cannot find gives no error: its characters are boxes on the
// card, and the build is green.
test("every font of the share cards has Chinese and Japanese behind it", () => {
  const card = read("app/components/OgImage/Spook.takumi.vue");
  const used = new Set(
    [...card.matchAll(/class="font-((?:card-)?(?:sans|display|mono))\b/g)].map(
      (match) => match[1]!,
    ),
  );
  assert.deepEqual([...used].sort(), [
    "card-display",
    "card-mono",
    "card-sans",
  ]);

  const css = read("app/assets/css/main.css");
  for (const name of used) {
    const families = css.match(new RegExp(`--font-${name}:([^;]+);`))?.[1];
    assert.ok(families?.includes('"Noto Sans SC"'), `${name} has no Chinese`);
    assert.ok(families?.includes('"Noto Sans JP"'), `${name} has no Japanese`);
  }
});
