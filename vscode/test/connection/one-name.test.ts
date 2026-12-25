import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import test from "node:test";

// One module says what a home is called. A text that takes the name or the host
// from somewhere else misses the name somebody chose, and the address that
// tells two homes with one name apart.
const exceptions: Record<string, string[]> = {
  // Where the rule is made.
  "src/connection/home.ts": ["homeHost"],
  "src/connection/home-name.ts": ["homeHost"],
  // These keep the name the home told, to have it when it is not connected.
  "src/desktop.ts": ["remote.name"],
  "src/web/sessions.ts": ["remote.name"],
  "src/desktop/sign-in/recognition.ts": ["remote.name"],
  // What was saved, for the same rule.
  "src/desktop/connections/manage.ts": ["remote.name"],
};

test("every text gets the name of a home from one place", () => {
  const found: Record<string, string[]> = {};
  for (const file of globSync("src/**/*.ts")) {
    const code = readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "");
    const ways = [
      /\b(?:remote|connected|lost|away)\??\.name\b/.test(code) && "remote.name",
      /\bhomeHost\b/.test(code) && "homeHost",
    ].filter((way) => way !== false);
    if (ways.length) found[file.replaceAll("\\", "/")] = ways;
  }
  assert.deepEqual(found, exceptions);
});
