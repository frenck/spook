import "../own-lock.ts";

import assert from "node:assert/strict";
import test from "node:test";

import type { Address } from "../../../src/connection/home.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeSecrets } from "../../storage.ts";

const { window } = fakeVscode();
const { askHeaders, headerNameProblem, headerValueProblem } =
  await import("../../../src/desktop/connections/headers.ts");
const { Homes } = await import("../../../src/desktop/homes.ts");
const { passAt } = await import("../../../src/desktop/pass.ts");

const address = "https://home.example/" as Address;
const homes = new Homes(fakeSecrets());
const now = () => passAt(address).headers;

// Selects what starts with these words, and types these texts.
async function ask(picks: string[], texts: string[]) {
  const shown: string[] = [];
  window.showInputBox = async (options: any) => {
    shown.push(...Object.values(options).map(String));
    const text = texts.shift();
    if (text !== undefined)
      assert.equal(options.validateInput(text), undefined);
    // Only the name of a header can be read along.
    assert.equal(!!options.password, options.title !== "Add a Header");
    return text;
  };
  window.showQuickPick = async (items: any[], options: any) => {
    const labels = items.map(({ label }) => label.replace(/^\$\(.*?\) /, ""));
    shown.push(...labels, ...Object.values(options).map(String));
    const pick = picks.shift();
    return items[labels.findIndex((label) => pick && label.startsWith(pick))];
  };
  const changed = await askHeaders(homes, address);
  return { changed, shown };
}

test("headers are added one after the other, and a value is never shown", async () => {
  const h = await ask(
    ["Add a Header", "Done"],
    ["X-Example-Id", "someone", " X-Example-Secret ", " hidden words "],
  );
  assert.ok(h.changed);
  assert.deepEqual(now(), {
    "X-Example-Id": "someone",
    "X-Example-Secret": "hidden words",
  });
  assert.ok(!h.shown.some((text) => /someone|hidden words/.test(text)));
});

test("a header can change, whatever its capitals, and go", async () => {
  await ask(["X-Example-Id", "Change", "Done"], ["else"]);
  assert.equal(now()?.["X-Example-Id"], "else");
  await ask(["Add a Header", "Done"], ["x-example-id", "third"]);
  assert.deepEqual(now(), {
    "X-Example-Secret": "hidden words",
    "x-example-id": "third",
  });
  // The last one that goes ends it, as there is nothing left to show.
  const gone = await ask(["X-Example-Secret", "Remove", "x-ex", "Remove"], []);
  assert.ok(gone.changed);
  assert.deepEqual(now() ?? {}, {});
  assert.equal((await ask([], [])).changed, false);
});

test("ten is the most", async () => {
  await homes.changePass(address, () => ({
    headers: Object.fromEntries(
      Array.from({ length: 10 }, (_, index) => ["X-" + index, "value"]),
    ),
  }));
  const { shown } = await ask(["Done"], []);
  assert.ok(shown.includes("X-9"));
  assert.ok(!shown.some((text) => text.startsWith("Add a Header")));
});

test("names and values that do not belong there say why", () => {
  for (const name of [
    ...["Cookie", "HOST", "Origin", "connection", "Upgrade", "Content-Type"],
    ...["Transfer-Encoding", "Sec-Fetch-Mode", "Proxy-Authorization"],
    ...["X-Forwarded-For", "Forwarded", "TE", "Keep-Alive"],
  ])
    assert.match(headerNameProblem(name)!, /connection itself/, name);
  assert.match(headerNameProblem("authorization")!, /your own sign-in/);
  for (const name of ["", "X Example", "X-Example:", "X-É", "X\r\nY"])
    assert.match(headerNameProblem(name)!, /letters, digits/, name);
  for (const name of ["CF-Access-Client-Id", "X-Host", "Hosts", "Second"])
    assert.equal(headerNameProblem(name), undefined, name);

  for (const value of ["", "a\nb", "a\r\nX: y", "é", "\0", "a\tb"])
    assert.ok(headerValueProblem(value));
  assert.equal(headerValueProblem("Basic abc== ~!"), undefined);
});
