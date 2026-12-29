const assert = require("node:assert/strict");
const { readFileSync, unlinkSync } = require("node:fs");
const { join } = require("node:path");

exports.activate = async (context) => {
  const file = join(process.env.SPOOK_TEST_ROOT, "session");
  const contents = readFileSync(file, "utf8");
  unlinkSync(file);
  let session;
  try {
    session = JSON.parse(contents);
  } catch {
    throw new Error("Invalid disposable desktop session");
  }
  assert.match(session.home, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(session.home, process.env.SPOOK_TEST_HOME + "/");
  await context.secrets.store("spook.session", JSON.stringify([session]));
  await context.workspaceState.update("spook.connectedHome", session.home);
  const root = require("vscode").workspace.workspaceFolders?.[0]?.uri;
  if (root?.scheme === "spook-config") {
    assert.equal(root.authority, "Canal House");
    await context.globalState.update("spook.workspaceRoots", [
      { home: session.home, uri: root.toString(), label: root.authority },
    ]);
  }
  // VS Code shows no dialogs in the window of a test. Give the answer here.
  const answer = process.env.SPOOK_TEST_ANSWER;
  if (answer)
    require("vscode").window.showWarningMessage = async (_message, ...items) =>
      items.find((item) => item === answer);
  await require("./dist/desktop.cjs").activate(context);
  // VS Code can retain a document after its tab closes. Check the actual
  // workspace locator and scoped recovery copy independently of that cache.
  return {
    async hasCopy(kind, text) {
      const prefix = "spook.recovery.";
      const namespace = context.workspaceState.get("spook.draftNamespace");
      for (const key of context.workspaceState.keys()) {
        if (!key.startsWith(prefix)) continue;
        const entry = context.workspaceState.get(key);
        if (
          !entry?.scoped ||
          entry.home !== session.home ||
          entry.ref.kind !== kind.toLowerCase()
        )
          continue;
        const stored = await context.secrets.get(
          "spook.draft." + namespace + "." + key.slice(prefix.length),
        );
        if (stored && JSON.parse(stored).text === text) return true;
      }
      return false;
    },
  };
};
