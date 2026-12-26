import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";

import type { l10n } from "vscode";

import type { Address } from "../../src/connection/home.ts";
import { authorize } from "../../src/desktop/oauth.ts";
import { callbackPage } from "../../src/desktop/oauth-page.ts";
import { initializeTranslations } from "../../src/i18n.ts";
import { useDutch } from "../dutch.ts";

const send = fetch;

// What the browser gets for this answer of Home Assistant.
async function visit(t: TestContext, answer: string) {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ access_token: "access", refresh_token: "refresh" }),
  );
  let page!: Promise<{ response: Response; body: string }>;
  await authorize(
    "https://home.example/" as Address,
    async (url) => {
      const params = new URL(url).searchParams;
      page = send(
        params.get("redirect_uri") +
          "?" +
          answer.replace("STATE", params.get("state")!),
      ).then(async (response) => ({ response, body: await response.text() }));
      return true;
    },
    AbortSignal.timeout(500),
  ).catch(() => undefined);
  return page;
}

test("a sign-in ends on a page that loads and runs nothing", async (t) => {
  const { response, body } = await visit(t, "code=private-code&state=STATE");
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("content-type"),
    "text/html; charset=utf-8",
  );
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");

  const policy = response.headers.get("content-security-policy")!;
  assert.match(policy, /^default-src 'none'; style-src 'nonce-[^']+';/);
  assert.doesNotMatch(policy, /script-src|img-src|unsafe|http/);
  assert.ok(body.includes(policy.match(/nonce-([^']+)/)![1]));

  assert.match(body, /VS Code takes it from here/);
  assert.match(body, /You can close this tab/);
  assert.match(body, /<svg/);
  assert.match(body, /prefers-color-scheme:dark/);
  assert.doesNotMatch(
    body,
    /<script|<link|<img|\bsrc=|\bhref=|url\(|\son\w+=/i,
  );
  // VS Code still has to fetch the tokens, so nothing is connected yet.
  assert.doesNotMatch(body, /connected|private-code/i);
});

test("a refused or strange sign-in gets a plain page without the ghost", async (t) => {
  for (const [answer, title] of [
    ["error=access_denied&state=STATE", /You are not signed in/],
    ["code=private-code&state=other", /This page belongs to no sign-in/],
  ] as const) {
    const { response, body } = await visit(t, answer);
    assert.equal(response.status, 400);
    assert.match(body, title);
    assert.doesNotMatch(body, /<svg|private-code|access_denied/);
  }
});

test("the page speaks the language of VS Code", (t) => {
  useDutch(t);
  const { html } = callbackPage("signedIn");
  assert.match(html, /<html lang="nl">/);
  assert.doesNotMatch(html, /takes it from here|close this tab/);

  initializeTranslations("fr", {
    t: () => `"><script>injected</script>`,
  } as unknown as typeof l10n);
  assert.doesNotMatch(callbackPage("denied").html, /<script/i);
});

test("the ghost is the waving one of the design, only standing still", async () => {
  const original = await readFile(
    new URL(
      "../../../design/spook/export/svg/light/spook_waving.svg",
      import.meta.url,
    ),
    "utf8",
  );
  const drawn = (svg: string) => svg.match(/<svg[^>]*>\n(.*?)<\/svg>/s)?.[1];
  assert.equal(drawn(callbackPage("signedIn").html), drawn(original));
});
