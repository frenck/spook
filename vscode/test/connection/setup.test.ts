import assert from "node:assert/strict";
import test from "node:test";

import { knowSavedHomes } from "../../src/connection/home-name.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { linkedName, messageLink } from "../message-link.ts";

const { window } = fakeVscode();
const { offerSetup } = await import("../../src/connection/setup.ts");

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
