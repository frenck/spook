import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { MODES, shotsOnDisk, sizesOnDisk } from "../screenshots/files.ts";
import { usedShots } from "../screenshots/used.ts";
import { DEFAULT_LANGUAGE, LANGUAGES } from "../shared/utils/languages.ts";

const APP = new URL("../app/", import.meta.url);

// These may go without: their frame has a shape of its own, whatever is in
// it, so a picture that arrives late moves nothing.
const IN_A_FIXED_FRAME = new Set([
  "components/content/ThemeCard.vue: name",
  "components/tour/TourShot.vue: name",
  "pages/index.vue: theme-spook-dashboard",
]);

test("every screenshot has a size, light and dark, in every language", async () => {
  for (const { code } of LANGUAGES) {
    const sizes = await sizesOnDisk(code);

    for (const mode of MODES) {
      for (const name of shotsOnDisk(code, mode)) {
        const size = sizes[name]?.[mode];
        assert.ok(
          size && size.width > 0 && size.height > 0,
          `${code}: no size for the ${mode} "${name}"`,
        );
      }
    }
  }
});

test("every screenshot the website uses has a size", async () => {
  const sizes = await sizesOnDisk(DEFAULT_LANGUAGE);

  for (const [name, files] of usedShots()) {
    assert.ok(sizes[name], `no size for "${name}", used in ${[...files]}`);
  }
});

// An image without a size takes no room until it is there, and then pushes
// down everything below it.
test("every image of a screenshot is given its size", () => {
  let checked = 0;

  for (const file of readdirSync(APP, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".vue")) {
      continue;
    }

    const source = readFileSync(new URL(file, APP), "utf8");
    for (const [image] of source.matchAll(/<img\b[\s\S]*?\/>/g)) {
      const [, shot, mode] =
        image.match(/:src="(?:screenshot|picture)\(([^,]+), '(\w+)'/) ?? [];
      if (!shot) {
        continue;
      }

      checked += 1;
      const place = `${file}: ${shot.replaceAll("'", "")}`;
      if (IN_A_FIXED_FRAME.has(place)) {
        continue;
      }

      assert.match(
        image,
        new RegExp(
          `v-bind="\\w*sizes\\?\\.${mode}"|width="\\d+"\\s+height="\\d+"`,
          "i",
        ),
        `${place}: the ${mode} image has no size`,
      );
    }
  }

  // Both images of the screenshot itself, at the very least.
  assert.ok(checked >= 2);
});
