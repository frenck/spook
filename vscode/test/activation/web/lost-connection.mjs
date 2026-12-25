// Pull the plug on a home, a few times in a row, with ten tabs open. Every tab
// stays, and so does what somebody was typing.
import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { installHallway } from "../hallway/hallway-fixture.mjs";
import { assistant } from "./home/assistant.mjs";
import { workbench } from "./workbench.mjs";

// Every pause before a reconnect is longer when the last one was just now. Ten
// drops take five minutes: pass --ten to do them anyway.
const drops = process.argv.includes("--ten") ? 10 : 3;

// Home Assistant keeps running behind a cable that can be pulled.
async function cable(home) {
  const sockets = new Set();
  let plugged = true;
  const { port, hostname } = new URL(home.url);
  const server = createServer((socket) => {
    if (!plugged) return socket.destroy();

    const target = connect(Number(port), hostname);
    for (const [end, other] of [
      [socket, target],
      [target, socket],
    ]) {
      sockets.add(end);
      end.on("error", () => {});
      end.on("close", () => {
        sockets.delete(end);
        other.destroy();
      });
    }
    socket.pipe(target).pipe(socket);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    ...home,
    url: "http://127.0.0.1:" + server.address().port,
    pull() {
      plugged = false;
      for (const socket of sockets) socket.destroy();
    },
    plugIn() {
      plugged = true;
    },
    async close() {
      this.pull();
      server.close();
      await home.close();
    },
  };
}

const start = async (root) => cable(await assistant(root, installHallway));

await workbench(start, async ({ home, page, command, status, picker }) => {
  const rows = picker.locator(".monaco-list-row:visible");
  const line = page.locator(".monaco-editor .view-line:visible");

  await command("Open by Name…");
  await page.getByPlaceholder("https://home.example.com").fill(home.url);
  const [login] = await Promise.all([
    page.context().waitForEvent("page", { timeout: 30000 }),
    page.keyboard.press("Enter"),
  ]);
  await login.waitForURL(home.url + "/auth/authorize**");
  await login.locator("input[type=password]").fill(home.password);
  await login.locator("input[type=text]").first().fill(home.username);
  await login.locator("input[type=password]").press("Enter");
  await status("Test Home");
  await picker.waitFor();
  await page.keyboard.press("Escape");

  const tabs = async () =>
    (await page.locator(".tab .label-name").allTextContents()).sort();
  async function open(kind, name) {
    const before = (await tabs()).length;
    await command("Open " + kind);
    await rows.filter({ hasText: name }).first().click();
    for (let i = 0; i < 100 && (await tabs()).length === before; i++)
      await delay(100);
  }
  await open("Automation", "Browser smoke");
  await command("Open X-ray Dependency Graph");
  await picker.locator("input").first().fill("automation.hallway_lighting");
  await rows.filter({ hasText: "Hallway lighting" }).first().click();
  await page.locator(".tab").nth(1).waitFor();
  await open("Script", "Browser smoke");
  await open("Script", "Input example");
  await open("Script", "Movie night");
  await open("Script", "Trace example");
  await open("Dashboard", "Unopened");
  await open("Dashboard", "Browser smoke");
  await command("Preview Dashboard Draft");
  await page.locator(".tab").nth(8).waitFor();
  await open("Automation", "Hallway lighting");
  const opened = await tabs();
  assert.equal(opened.length, 10, opened.join(", "));

  // Not with the mouse: a line can be wider than its half of the window.
  const focusEditor = () => command("View: Focus Active Editor Group", "");

  // Something somebody was in the middle of, on the first line.
  await line
    .filter({ hasText: /^alias:/ })
    .first()
    .waitFor();
  await focusEditor();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" tonight");
  const edited = line.filter({ hasText: "tonight" }).first();
  await edited.waitFor();
  // The icon of a mark is a picture in the margin, named after its answer:
  // pass or not-passed, with -earlier behind it while the home is away.
  const mark = (kind) =>
    page.evaluate(
      (name) =>
        [...document.querySelectorAll(".monaco-editor .cgmr")].filter((node) =>
          getComputedStyle(node).backgroundImage.includes(name),
        ).length,
      kind,
    );
  const until = async (what, check) => {
    for (let i = 0; i < 300; i++) {
      if (await check()) return;
      await delay(100);
    }
    throw new Error("Still waiting: " + what);
  };
  await until("a live mark", async () => (await mark("pass")) > 0);
  const marks = await mark("pass");
  const bar = page.locator(".statusbar-item:visible");
  const away = bar.filter({ has: page.locator(".codicon-debug-disconnect") });
  const connected = bar
    .filter({ has: page.locator(".codicon-remote") })
    .filter({ hasText: /^\s*Test Home\s*$/ });
  const focused = () => page.evaluate(() => document.activeElement.className);
  const focus = await focused();
  const notices = page.locator(".notification-toast");
  await command("Notifications: Clear All Notifications", "");
  await focusEditor();

  for (let drop = 1; drop <= drops; drop++) {
    home.pull();
    await away.first().waitFor();
    await until("marks from earlier", async () => (await mark("-earlier")) > 0);
    assert.deepEqual(await tabs(), opened, "Tabs while away, drop " + drop);
    assert.equal(await mark("pass"), marks, "Marks while away, drop " + drop);
    await page.keyboard.press("End");
    await page.keyboard.insertText(String(drop % 10));

    home.plugIn();
    const started = Date.now();
    await connected.first().waitFor({ timeout: 90000 });
    await until("current marks", async () => (await mark("-earlier")) === 0);
    assert.deepEqual(await tabs(), opened, "Tabs once back, drop " + drop);
    assert.equal(await notices.count(), 0, "Notices, drop " + drop);
    assert.equal(await focused(), focus, "Focus, drop " + drop);
    console.log("Drop", drop, "back after", Date.now() - started, "ms");
  }
  const digits = Array.from({ length: drops }, (_, i) => (i + 1) % 10).join("");
  await line
    .filter({ hasText: "tonight" + digits })
    .first()
    .waitFor();
  assert.equal(await home.read("Automation"), "Original");
  console.log("Kept ten tabs, the marks and an edit over", drops, "drops");
});
