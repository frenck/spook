import assert from "node:assert/strict";
import test from "node:test";

import { knowSavedHomes } from "../../src/connection/home-name.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { linkedName, messageLink } from "../message-link.ts";

const { window, env, workspace } = fakeVscode({
  Uri: { parse: String },
});
const { offerSetup } = await import("../../src/connection/setup.ts");
const { setupIssue } = await import("../../src/protocol/setup.ts");

test("the name of a home never becomes a link in the question about its setup", async (t) => {
  const home = "https://home.example/";
  knowSavedHomes([{ home, name: linkedName }]);
  t.after(() => knowSavedHomes([]));
  const messages: string[] = [];
  window.showInformationMessage = (message: string) =>
    void messages.push(message);

  assert.equal(await offerSetup(home, "disabled", () => true), undefined);
  assert.match(messages[0], /^Lamp .* · Spook is disabled/);
  assert.doesNotMatch(messages[0], messageLink);
});

test("a Spook from before the editor says which one is needed, and where to update", async () => {
  workspace.getConfiguration = () => ({ get: () => "" });
  const messages: string[] = [];
  const links: string[] = [];
  env.openExternal = async (url: string) => !!links.push(url);
  window.showInformationMessage = async (message: string, action: unknown) => {
    messages.push(message);
    return action;
  };

  const next = await offerSetup(
    "https://home.example/",
    "outdated",
    () => true,
  );
  assert.equal(next, "wait");
  assert.match(messages[0], /needs Spook 6\.2\.0 or later in Home Assistant/);
  assert.equal(messages.length, 1);
  assert.deepEqual(links, ["https://home.example/config/updates"]);
});

test("only a Spook from before the editor is too old for it", async () => {
  const issueOf = (version?: unknown) =>
    setupIssue(async (type) => {
      if (type === "auth/current_user") return { is_admin: true } as any;
      if (type === "manifest/get") return { domain: "spook", version } as any;
      return [{ domain: "spook", state: "loaded" }] as any;
    }).then((found) => found?.issue);

  for (const version of ["6.1.0", "6.1.0b2", "5.12.0", "0.9.1"])
    assert.equal(await issueOf(version), "outdated", version);
  for (const version of ["6.2.0", "6.2.0b1", "6.10.0", "7.0.0", "", undefined])
    assert.equal(await issueOf(version), "unavailable", String(version));
});
