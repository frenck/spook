import assert from "node:assert/strict";
import test from "node:test";

import { fakeVscode } from "../../fake-vscode.ts";
import { at } from "../street.ts";

const { env, window } = fakeVscode({
  // VS Code opens a Uri with its query decoded.
  Uri: { parse: decodeURIComponent },
  window: {
    withProgress: (
      _: object,
      work: (progress: object, cancel: object) => unknown,
    ) => work({}, { onCancellationRequested: () => ({ dispose() {} }) }),
    showErrorMessage() {},
  },
});
const { signInWithBrowser } =
  await import("../../../src/desktop/sign-in/browser.ts");

// A proxy like Nginx Proxy Manager can refuse "=http://" in an address.
test("the sign-in page opens with its callback address still encoded", async () => {
  const opened: string[] = [];
  const failures: string[] = [];
  window.showErrorMessage = (message: string) => void failures.push(message);
  env.openExternal = async (address: string) => {
    opened.push(address);
    return false;
  };

  const home = at("https://home.example/");
  await signInWithBrowser({
    home: { home },
    address: home,
    signal: new AbortController().signal,
  } as unknown as Parameters<typeof signInWithBrowser>[0]);

  assert.equal(opened.length, 1);
  assert.match(opened[0]!, /[?&]client_id=http%3A%2F%2F127\.0\.0\.1%3A\d+%2F&/);
  assert.match(opened[0]!, /[?&]redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A/);
  assert.doesNotMatch(opened[0]!, /=http:\/\//);
  assert.equal(failures.length, 1);
});
