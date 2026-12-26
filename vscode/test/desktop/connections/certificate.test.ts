import "../own-lock.ts";

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import type { Address } from "../../../src/connection/home.ts";
import { fakeVscode } from "../../fake-vscode.ts";
import { fakeSecrets } from "../../storage.ts";
import { Uri } from "../../vscode.ts";
import { certificates, password } from "../certificates.ts";

const files = certificates();
const { window, workspace } = fakeVscode();
const { askCertificate } =
  await import("../../../src/desktop/connections/certificate.ts");
const { Homes } = await import("../../../src/desktop/homes.ts");
const { keepPass, passAt } = await import("../../../src/desktop/pass.ts");

const address = "https://home.example/" as Address;
const homes = new Homes(fakeSecrets());

type Answers = { file?: Uint8Array; passwords?: string[]; pick?: string };

async function ask(
  t: TestContext,
  { file, passwords = [], pick = "" }: Answers,
) {
  const prompts: string[] = [];
  const errors: string[] = [];
  const picks: { title: string; placeHolder: string }[] = [];
  window.showOpenDialog = async () => file && [Uri.file("/home/lee/private")];
  window.showErrorMessage = async (text: string) => void errors.push(text);
  window.showInputBox = async (options: any) => {
    assert.ok(options.password);
    prompts.push(options.prompt);
    return passwords.shift();
  };
  window.showQuickPick = async (items: any[], options: any) => {
    picks.push(options);
    return items.find(({ label }) => label.includes(pick || "nothing"));
  };
  workspace.fs = {
    async stat() {
      if (!file!.length) throw new Error("/home/lee/private");
      return { size: file!.length };
    },
    readFile: async () => file,
  };
  t.after(() => keepPass(address, {}));
  const changed = await askCertificate(homes, address);
  return { changed, prompts, errors, picks };
}

test("a certificate takes its password, and says when that is wrong", async (t) => {
  const h = await ask(t, { file: files.lee, passwords: ["wrong", password] });
  assert.ok(h.changed);
  assert.deepEqual(h.prompts, [
    "The password of this file",
    "That password is not right. Try again.",
  ]);
  assert.equal(passAt(address).certificate?.password, password);
});

test("a file without a password asks for none", async (t) => {
  const h = await ask(t, { file: files.withoutPassword });
  assert.ok(h.changed);
  assert.deepEqual(h.prompts, []);
});

test("what cannot be used says why, and changes nothing", async (t) => {
  for (const [answers, expected] of [
    [{ file: files.withoutKey, passwords: [password] }, /without its key/],
    [{ file: Buffer.from("a letter") }, /cannot read this file/],
    [{ file: Buffer.alloc(200_000) }, /cannot read this file/],
    [{ file: Buffer.alloc(0) }, /cannot read this file/],
  ] as const) {
    const h = await ask(t, answers as Answers);
    assert.equal(h.changed, false);
    assert.equal(h.errors.length, 1);
    assert.match(h.errors[0], expected);
    assert.doesNotMatch(h.errors[0], /private\b(?! key)/);
  }
  // Closing the dialog or the question for a password is no mistake.
  for (const answers of [{}, { file: files.lee }])
    assert.deepEqual((await ask(t, answers)).errors, []);

  t.mock.timers.enable({ apis: ["Date"], now: files.expires + 1e9 });
  const old = await ask(t, { file: files.lee, passwords: [password] });
  assert.match(old.errors[0], /has expired/);
  assert.deepEqual(passAt(address), {});
});

test("another certificate replaces it, and removing keeps the headers", async (t) => {
  await homes.changePass(address, () => ({
    headers: { "X-Example": "value" },
    certificate: { file: "old", password: "old", expires: Date.now() },
  }));
  const closed = await ask(t, {});
  assert.equal(closed.changed, false);
  assert.match(closed.picks[0].placeHolder, /^Valid until /);

  const passwords = [password];
  const other = await ask(t, { pick: "Another", file: files.sam, passwords });
  assert.ok(other.changed);
  assert.equal(passAt(address).certificate?.password, password);

  const removed = await ask(t, { pick: "Remove" });
  assert.ok(removed.changed);
  assert.equal(passAt(address).certificate, undefined);
  assert.deepEqual(passAt(address).headers, { "X-Example": "value" });
});
