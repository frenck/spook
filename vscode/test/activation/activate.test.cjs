const assert = require("node:assert/strict");
const { registerHooks } = require("node:module");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const manifest = require("../../package.json");

for (const entry of ["main", "browser"]) {
  test("activate the built " + entry + " extension", async (t) => {
    const hostPath = require.resolve("./host.cjs");
    delete require.cache[hostPath];
    const host = require(hostPath);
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
    const extension = require("../../" + manifest[entry]);
    await extension.activate(host.extensionContext);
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
    for (const { id } of mcpServerDefinitionProviders)
      assert(host.providers.has(id), id);
    await host.commands.get("spook.showPanel")();
    assert.equal(host.context.get("spook.panelAvailable"), true);
  });
}
