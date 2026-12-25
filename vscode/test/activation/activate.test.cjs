const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { registerHooks } = require("node:module");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

async function activate(t, entry, root, legacy = false, setup) {
  const manifest = require(join(root, "package.json"));
  const hostPath = require.resolve("./host.cjs");
  delete require.cache[hostPath];
  const host = require(hostPath);
  host.extensionContext.extension.packageJSON = manifest;
  if (legacy) {
    host.api.version = "1.100.0";
    // Explicitly override the host proxy's default callable for absent APIs.
    host.api.lm = entry === "main" ? {} : undefined;
    host.api.McpHttpServerDefinition = undefined;
  }
  // The extension host supplies this external module to the bundled code.
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      return name === "vscode"
        ? { shortCircuit: true, url: pathToFileURL(hostPath).href }
        : next(name, ctx);
    },
  });
  require.cache[hostPath].exports = host.api;
  t.after(() => {
    hooks.deregister();
    for (const item of host.extensionContext.subscriptions.reverse())
      item.dispose();
  });
  const check = setup?.(t, host, root);
  const extension = require(join(root, manifest[entry]));
  await extension.activate(host.extensionContext);
  await check?.();
  const { commands, views, mcpServerDefinitionProviders } =
    manifest.contributes;
  for (const { command } of commands) {
    // Inspection registers its reveal command only during a live session.
    if (command === "spook.revealInspection") continue;
    if (entry === "browser" && command === "spook.manageHomes") continue;
    assert(host.commands.has(command), command);
  }
  for (const { id } of Object.values(views).flat())
    assert(host.views.has(id), id);
  if (legacy) {
    assert.equal(host.providers.size, 0);
    assert.equal(host.context.get("spook.mcpEnabled"), false);
  } else {
    for (const { id } of mcpServerDefinitionProviders)
      assert(host.providers.has(id), id);
  }
  await host.commands.get("spook.showPanel")();
  assert.equal(host.context.get("spook.panelAvailable"), true);
}

for (const entry of ["main", "browser"]) {
  for (const legacy of [false, true]) {
    const host = legacy ? "VS Code 1.100 without MCP" : "VS Code with MCP";
    test(`activate the packaged ${entry} extension on a ${host} host stub`, async (t) => {
      await activate(t, entry, unpack(t), legacy, (_, host) => async () => {
        let options;
        host.api.window.showQuickPick = (rows) => {
          options = rows;
          return undefined;
        };
        await host.commands.get("spook.aiAssistance")();
        assert.deepEqual(
          options.map((row) => row.action),
          [
            "agent",
            "workflows",
            "skill",
            "instructions",
            "tools",
            "mcp",
            "guide",
          ],
        );
      });
    });
  }
}

function unpack(t) {
  const root = mkdtempSync(join(tmpdir(), "spook-activation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("unzip", [
    "-q",
    join(__dirname, "../../dist/spook.vsix"),
    "extension/*",
    "-d",
    root,
  ]);
  return join(root, "extension");
}

test("a saved desktop connection follows a rename and closes on replacement", async (t) => {
  await activate(t, "main", unpack(t), false, require("./saved-login.cjs"));
});

test("a release package links its changelog to the release tag", (t) => {
  const root = unpack(t);
  const { version } = require(join(root, "package.json"));
  // Dev builds carry the placeholder 0.0.0 and have no release tag.
  if (version === "0.0.0") return t.skip("dev build");
  const link = "https://github.com/frenck/spook/releases/tag/";
  const changelog = readFileSync(join(root, "changelog.md"), "utf8");
  const record = JSON.parse(
    readFileSync(join(__dirname, "../../dist/release.json"), "utf8"),
  );
  assert.equal(version, record.editor_version);
  assert(changelog.includes(link + record.tag + "?"), link);
});
