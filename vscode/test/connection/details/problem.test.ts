import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";

import type { ExtensionContext } from "vscode";
import { parse } from "yaml";

import type { Remote } from "../../../src/connection/session.ts";
import { note, openLog } from "../../../src/log.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands={}, env={clipboard:{}}, window={}, version="1.130.0";
  export const Uri={parse:value=>value};
`);
const { commands, env, window } = await import(api);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "vscode"
      ? { shortCircuit: true, url: api }
      : next(specifier, context);
  },
});
const { problemReport, registerProblemReport, whereItRuns } =
  await import("../../../src/connection/details/problem.ts");
hooks.deregister();

const remote = {
  name: "Lee's house",
  home: "https://kitchen.example:8123/",
  address: "https://kitchen.example:8123/",
  client: {
    homeassistant: "2026.12.1",
    result: {
      version: "6.2.0",
      protocol: 1,
      capabilities: ["script.open", "light.hallway"],
    },
  },
} as unknown as Remote;

function host(t: TestContext) {
  const log = openLog({ info() {}, warn() {} });
  t.after(() => log.dispose());
  Object.assign(env, { appName: "Visual Studio Code", appHost: "desktop" });
  env.remoteName = undefined;

  const copied: string[] = [];
  const opened: string[] = [];
  const messages: string[] = [];
  env.clipboard.writeText = async (text: string) => copied.push(text);
  env.openExternal = async (url: string) => !!opened.push(url);
  window.showInformationMessage = (text: string) => messages.push(text);
  window.showErrorMessage = (text: string) => messages.push(text);
  const state = {
    remote: remote as Remote | undefined,
    receive: undefined as unknown as (action: unknown) => Promise<void>,
    webview: { html: "", onDidReceiveMessage: undefined as unknown },
    created: 0,
  };
  state.webview.onDidReceiveMessage = (fn: typeof state.receive) =>
    (state.receive = fn);
  window.createWebviewPanel = (
    _type: string,
    _title: string,
    _column: unknown,
    options: unknown,
  ) => {
    assert.deepEqual(options, {
      enableScripts: true,
      localResourceRoots: [],
      enableCommandUris: false,
    });
    state.created++;
    return { webview: state.webview, onDidDispose() {}, reveal() {} };
  };
  let show!: () => void;
  commands.registerCommand = (id: string, fn: () => void) => {
    assert.equal(id, "spook.reportProblem");
    show = fn;
  };
  registerProblemReport(
    { subscriptions: [] } as unknown as ExtensionContext,
    () => state.remote,
    whereItRuns("6.2.0", false),
  );
  const shown = () =>
    state.webview.html
      .split(/<pre[^>]*>/)[1]
      .split("</pre>")[0]
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&amp;", "&");
  return { state, copied, opened, messages, show: () => show(), shown };
}

test("what is shown is exactly what gets copied, and nothing goes out before", async (t) => {
  const h = host(t);
  note("lost", { reason: "timeout" });
  h.show();
  assert.deepEqual([h.copied, h.opened, h.messages], [[], [], []]);
  assert.match(h.shown(), /6\.2\.0 in Visual Studio Code 1\.130\.0, desktop/);
  assert.match(h.shown(), /Home Assistant 2026\.12\.1 with Spook 6\.2\.0/);
  assert.match(h.shown(), /This Spook can do: script\.open\n/);
  assert.match(h.shown(), /This Spook cannot do: .*editor\.search/);
  assert.match(h.shown(), /Lost the connection: timeout/);
  assert.doesNotMatch(h.state.webview.html, /Lee|kitchen|light\.hallway/);

  // A line that comes in later is not in what somebody read.
  note("disconnected", {});
  await h.state.receive("copy");
  assert.deepEqual(h.copied, [h.shown()]);
  assert.deepEqual(h.opened, []);

  await h.state.receive("report");
  assert.equal(h.copied[1], h.shown());
  assert.deepEqual(h.opened, [
    "https://github.com/frenck/spook/issues/new?template=bug_report.yml",
  ]);
  await h.state.receive("anything else");
  assert.equal(h.copied.length, 2);
});

test("a new look reads the log again in the same tab", (t) => {
  const h = host(t);
  h.state.remote = undefined;
  h.show();
  assert.match(h.shown(), /Not connected to a home/);
  assert.doesNotMatch(h.shown(), /Lost/);
  note("lost", { reason: "timeout" });
  h.show();
  assert.match(h.shown(), /Lost the connection/);
  assert.equal(h.state.created, 1);
});

test("the form stays closed when the report could not be copied", async (t) => {
  const h = host(t);
  h.show();
  env.clipboard.writeText = async () => {
    throw new Error("no clipboard");
  };
  await h.state.receive("report");
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.messages, ["Could not copy the report."]);
});

test("the place is one of a few words, never the name of a machine", (t) => {
  host(t);
  const place = (studio = false) => {
    const text = problemReport(whereItRuns("6.2.0", studio), undefined);
    return /, ([^,]*) on /.exec(text.split("\n")[0])![1];
  };
  assert.equal(place(), "desktop");
  assert.equal(place(true), "Studio Code Server");
  env.remoteName = "ssh-remote";
  assert.equal(place(), "SSH");
  env.remoteName = "kitchen-server";
  assert.equal(place(), "other");
  env.remoteName = undefined;
  env.appHost = "web";
  assert.equal(place(), "browser");
});

test("the bug form knows VS Code and names the command and button as they are", async () => {
  const form = parse(
    await readFile(
      new URL(
        "../../../../.github/ISSUE_TEMPLATE/bug_report.yml",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as {
    body: {
      id?: string;
      attributes: { description?: string; options?: string[] };
    }[];
  };
  const field = form.body.find(({ id }) => id === "vscode");
  assert.match(field!.attributes.description!, /Spook: Report a Problem…/);
  assert.match(field!.attributes.description!, /Copy and Open the Issue Form/);
  assert.ok(
    form.body.some(({ attributes }) =>
      attributes.options?.includes("The VS Code extension"),
    ),
  );
});
