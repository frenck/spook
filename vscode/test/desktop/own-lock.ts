// The lock between the windows of VS Code is one folder for everybody on this
// computer. So a test would wait for the other tests, and for the VS Code
// somebody works in. Import this before anything else: the place of the lock is
// decided when its module loads.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "spook-test-lock-"));
for (const name of ["TMPDIR", "TMP", "TEMP"]) process.env[name] = folder;
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
