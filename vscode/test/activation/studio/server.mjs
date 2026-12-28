import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { mixedSecret } from "../adoption/mixed.mjs";
import { captureFailure } from "../failure.mjs";
import { availablePort } from "../web/home/assistant.mjs";
import { ingress } from "./ingress.mjs";

// Check every destination, including transient redirects and popup fragments.
// Retain only the outcome so a failure cannot print the offending URL.
export function watchBrowserUrls(page, token) {
  const context = page.context();
  const watched = new Set();
  let disclosed = false;
  function inspect(target) {
    const url = target.url();
    if (url.includes(mixedSecret) || (token && url.includes(token)))
      disclosed = true;
  }
  function watch(tab) {
    watched.add(tab);
    inspect(tab);
    tab.on("framenavigated", inspect);
    tab.on("websocket", inspect);
  }
  watch(page);
  context.on("page", watch);
  context.on("request", inspect);
  return () => {
    context.off("page", watch);
    context.off("request", inspect);
    for (const tab of watched) {
      tab.off("framenavigated", inspect);
      tab.off("websocket", inspect);
    }
    assert.ok(!disclosed, "Studio exposed a secret in a browser URL");
  };
}

export async function server({
  directory,
  root,
  profile,
  extensions,
  folder,
  browser,
  check,
  home,
  browserToken = home?.token,
  integration,
  installed,
  journal,
  traffic,
  expectNoTraffic = false,
  panel,
  renewSession = false,
  promptForTrust = false,
  port,
}) {
  const pairLog = join(root, "negotiated.jsonl");
  rmSync(pairLog, { force: true });
  rmSync(pairLog + ".secret", { force: true });
  if (expectNoTraffic) {
    assert.ok(home && traffic);
    writeFileSync(traffic, "", { flag: "wx" });
  }
  // Only the test proxy reaches the app's passwordless listener. The
  // temporary root is private and the socket never binds a TCP port.
  const socket = join(root, "studio.sock");
  const origin = panel
    ? undefined
    : "http://127.0.0.1:" + (port ?? (await availablePort()));
  const password = randomBytes(32).toString("hex");
  const child = spawn(
    join(directory, "lib/node"),
    [
      ...(home
        ? ["--require", resolve("test/activation/studio/route.cjs")]
        : []),
      directory,
      ...(panel
        ? ["--socket", socket, "--socket-mode", "0600", "--auth", "none"]
        : ["--bind-addr", new URL(origin).host, "--auth", "password"]),
      "--user-data-dir",
      profile,
      "--extensions-dir",
      extensions,
      "--disable-telemetry",
      "--disable-update-check",
      "--disable-proxy",
      ...(promptForTrust ? [] : ["--disable-workspace-trust"]),
      folder,
    ],
    {
      stdio: "ignore",
      detached: true,
      env: {
        PATH: process.env.PATH,
        HOME: profile,
        CODE_SERVER_CONFIG: join(profile, "config.yaml"),
        // The published Spook is in the registry. Studio would show that one,
        // with an update, where a test looks for the one it installed.
        EXTENSIONS_GALLERY: JSON.stringify({ serviceUrl: "" }),
        ...(!panel && { PASSWORD: password }),
        ...(home && {
          HASS_SERVER: "http://supervisor/core",
          HASS_TOKEN: home.token,
          SUPERVISOR_TOKEN: home.token,
          SPOOK_TEST_HOME: home.url,
          SPOOK_TEST_PAIR_LOG: pairLog,
          SPOOK_TEST_MIXED_SECRET: mixedSecret,
          SPOOK_TEST_SAVE_JOURNAL: journal,
          SPOOK_TEST_TRAFFIC: traffic,
        }),
      },
    },
  );
  const stopped = once(child, "close").catch(() => {});
  let page, proxy, checkUrls;
  try {
    page = await browser.newPage();
    checkUrls = watchBrowserUrls(page, browserToken);
    page.setDefaultTimeout(20000);
    if (panel) {
      proxy = await ingress(socket, panel);
      assert.equal((await fetch(proxy.url)).status, 401);
      // Reusing the app path carries the previous session cookie across
      // restarts. It must fail before we issue a fresh browser session.
      const context = page.context();
      if (renewSession) {
        assert.ok(
          (await context.cookies(proxy.url)).some(
            ({ name }) => name === "studio_fixture",
          ),
          "Expected a prior session cookie on the original Ingress path",
        );
        const denied = await context.request.get(proxy.url);
        assert.equal(denied.status(), 401);
        await denied.dispose();
        console.log("Rejected the previous session on the same Ingress path");
      }
      await proxy.signIn(context);
    }
    for (let i = 0; i < 150; i++) {
      if (!child.pid || child.exitCode !== null)
        throw new Error("code-server failed to start");
      if (
        proxy
          ? existsSync(socket)
          : (
              await fetch(origin + "/healthz", {
                signal: AbortSignal.timeout(1000),
              }).catch(() => undefined)
            )?.ok
      )
        break;
      await delay(100);
    }

    const base = proxy?.url ?? origin + "/";
    const url = base + "?folder=" + encodeURIComponent(folder);
    let workbench = page;
    if (proxy) {
      // Model the app panel as a same-origin frame. Only the outer shell
      // is synthetic. Browser navigation inside it must cross the proxy.
      const shell = new URL("/studio-panel", base).href;
      await page.route(shell, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><iframe name="studio" style="position:fixed;inset:0;width:100%;height:100%;border:0" src="${url}"></iframe>`,
        }),
      );
      await page.goto(shell);
      workbench = page.frame({ name: "studio" });
      assert.ok(workbench, "Missing Studio panel");
    } else {
      await page.goto(url);
      const input = workbench.locator("input[type=password]");
      await input.fill(password);
      await input.press("Enter");
    }
    await workbench.locator(".monaco-workbench").waitFor();
    if (proxy) {
      await check(page, workbench);
      assert.ok(
        workbench.url().startsWith(base),
        "Studio left the Ingress path",
      );
      assert.ok(proxy.requests > 0, "No HTTP requests through Ingress");
      assert.ok(proxy.upgrades > 0, "No WebSocket upgrade through Ingress");
      console.log(
        "Verified Studio HTTP and WebSocket routing through the Ingress fixture",
      );
    } else await check(page);
    if (home && !expectNoTraffic) {
      const version =
        integration ??
        JSON.parse(readFileSync("dist/release.json", "utf8")).version;
      const records = readFileSync(pairLog, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      for (const row of records) {
        assert.equal(row.extension, installed);
        if (!Array.isArray(version)) assert.equal(row.integration, version);
        assert.equal(row.protocol, 1);
      }
      if (Array.isArray(version))
        assert.deepEqual(
          records
            .map((row) => row.integration)
            .filter((v, i, all) => i === 0 || all[i - 1] !== v),
          version,
        );
      console.log(
        "Verified protocol 1 with extension",
        installed,
        "and integration",
        version,
      );
    }
  } catch (error) {
    await captureFailure(page, "studio");
    throw error;
  } finally {
    try {
      await Promise.all([page?.close(), proxy?.close()]);
    } finally {
      if (child.pid && child.exitCode === null && !child.signalCode) {
        process.kill(-child.pid, "SIGTERM");
      }
      await stopped;
      if (panel) rmSync(socket, { force: true });
      checkUrls?.();
    }
    assert.ok(
      !existsSync(pairLog + ".secret"),
      "Studio attempted to disclose a secret in a WebSocket request",
    );
  }
  if (expectNoTraffic) {
    // route.cjs records every outbound Supervisor frame, including auth.
    assert.equal(
      readFileSync(traffic, "utf8").length,
      0,
      "Unexpected Studio traffic",
    );
    assert.equal(existsSync(pairLog), false, "Unexpected Spook handshake");
  }
}
