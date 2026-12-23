// Exercise the packaged extension with VS Code's locale loader, isolated from
// user profiles. The empty core language pack leaves VS Code's own UI English.
import { runTests, downloadAndUnzipVSCode } from "@vscode/test-electron";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
const version = process.env.SPOOK_CODE_VERSION ?? "1.151.1";
const executable =
  process.env.SPOOK_CODE_EXECUTABLE ??
  (await downloadAndUnzipVSCode({
    version,
    cachePath: resolve("node_modules/.cache/vscode-test-electron"),
  }));
const supported = ["en", "de", "es", "fr", "it", "ja", "nl", "pt-br", "zh-cn"];
const selected = process.argv.slice(2);
// Reuse a disposable profile to exercise cached translations across restarts.
const root = mkdtempSync(join(realpathSync(tmpdir()), "spook-language-"));
try {
  const profile = join(root, "profile"),
    extension = join(root, "extension");
  mkdirSync(profile);
  execFileSync("unzip", ["-q", "dist/spook.vsix", "extension/*", "-d", root]);
  const core = join(root, "core.json");
  writeFileSync(core, JSON.stringify({ contents: {} }));
  for (const language of selected.length ? selected : supported) {
    if (!supported.includes(language))
      throw new Error("Unsupported locale " + language);
    writeFileSync(
      join(profile, "languagepacks.json"),
      JSON.stringify({
        [language]: {
          hash: "fixture-" + language,
          translations: { vscode: core },
        },
      }),
    );
    const test = join(extension, "locale-test.cjs");
    writeFileSync(
      test,
      `const vscode=require("vscode"),assert=require("node:assert/strict");
exports.run=async()=>{
const language=${JSON.stringify(language)};
const ext=vscode.extensions.getExtension('frenck.spook');
assert.equal(vscode.env.language,language);
await ext.activate();
const suffix=language==="en"?"":"."+language;
const manifest = require("./package.nls"+suffix+".json");
assert.equal(ext.packageJSON.description,manifest.description);
for (const id of ["spook.attachDebugger","spook.stopDebugRun"]) {
 const command=ext.packageJSON.contributes.commands.find(entry=>entry.command===id);
 assert.equal(command.title.value ?? command.title,manifest["command."+id]);
}
for(const token of ext.packageJSON.contributes.semanticTokenTypes){
  assert.equal(token.description,manifest["token."+token.id]);
}
for (const step of ext.packageJSON.contributes.walkthroughs[0].steps) {
  if (step.media.image) continue;
  assert.equal(step.media.markdown,manifest["walkthrough."+step.id+".markdown"]);
  assert.ok(require("node:fs").existsSync(require("node:path").join(ext.extensionPath,step.media.markdown)));
}
const expected=require("./l10n/bundle.l10n"+suffix+".json");
for(const key of ["Current variables","Recorded variable changes","Shared variables at pause","Sign in to Home Assistant in your browser","Welcome to Spook","Used in","Automations","Open by Name…","This YAML key appears more than once in the same mapping.","The draft must be a YAML mapping.","Home Assistant did not respond in time."]){
 assert.equal(vscode.l10n.t(key),expected[key],language+" "+key);
}
assert.equal(vscode.l10n.t("Connected · {0} ms", 42), expected["Connected · {0} ms"].replace("{0}", "42"));
console.log("Verified localized Spook manifest and runtime",language);
}`,
    );
    await runTests({
      vscodeExecutablePath: executable,
      extensionDevelopmentPath: extension,
      extensionTestsPath: test,
      launchArgs: [
        "--user-data-dir=" + profile,
        "--extensions-dir=" + join(root, "extensions"),
        "--locale=" + language,
        "--hidden-window",
        "--use-inmemory-secretstorage",
        "--disable-telemetry",
        "--disable-gpu",
      ],
      extensionTestsEnv: {
        ELECTRON_RUN_AS_NODE: undefined,
        VSCODE_IPC_HOOK: undefined,
        VSCODE_PORTABLE: undefined,
        VSCODE_EXTENSIONS: undefined,
        HASS_SERVER: undefined,
        HASS_TOKEN: undefined,
        SUPERVISOR_TOKEN: undefined,
        VSCODE_IPC_HOOK_CLI: undefined,
      },
    });
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
