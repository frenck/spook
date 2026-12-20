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
  return require("./dist/desktop.cjs").activate(context);
};
