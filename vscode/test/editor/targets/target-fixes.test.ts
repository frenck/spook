import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import type { CodeAction } from "vscode";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { EntityRenames } from "../../../src/editor/targets/target-health.ts";
import { targetReferences } from "../../../src/editor/targets/target-references.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={registerCommand(id,callback){this[id]=callback}};
 export const languages={registerCodeActionsProvider(_,provider){this.provider=provider}};
 export const window={showWarningMessage(){}}, workspace={}, Disposable={from(){}};
 export const CodeActionKind={QuickFix:"quickfix"}, CodeActionTriggerKind={Automatic:2};
 export class CodeAction {constructor(title,kind){this.title=title;this.kind=kind}}
 export class Range {constructor(start,end){this.start=start;this.end=end}}
 export class WorkspaceEdit {
   changes=[];
   replace(uri,{start,end},text){this.changes.push({uri,start,end,text})}
 }
`);
const { commands, languages, window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, ctx, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, ctx);
  },
});
const { registerTargetFixes } =
  await import("../../../src/editor/targets/target-fixes.ts");
hooks.deregister();

const text = `sequence:
  - action: light.turn_on
    target:
      entity_id: ['light.old', light.old] # light.old
`;
const start = text.indexOf("light.old");
const uri = "spook:/lights.yaml";

async function offer() {
  const registry = {
    entities: [{ id: "light.new" }, { id: "light.other" }],
    entity_renames: { "light.old": "light.new" },
    devices: [],
    areas: [],
    floors: [],
    labels: [],
  };
  let reads = 0;
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states") return [] as T;
        assert.equal(type, "spook/editor/target_registry");
        reads++;
        return structuredClone(registry) as T;
      },
    },
    ["target.registry"],
  );
  const doc = {
    uri,
    version: 1,
    isClosed: false,
    getText: () => text,
    offsetAt: (offset: number) => offset,
    positionAt: (offset: number) => offset,
  };
  window.activeTextEditor = { document: doc };
  const applied: unknown[] = [];
  workspace.applyEdit = ({ changes }: { changes: unknown[] }) => {
    applied.push(...changes);
    return true;
  };
  const renames = new EntityRenames();
  registerTargetFixes(
    async () => ({
      data,
      kind: "script",
      current: () => true,
      refs: targetReferences(text, "script"),
    }),
    () => renames,
  );
  const actions: CodeAction[] = await languages.provider.provideCodeActions(
    doc,
    { start, end: start },
    { triggerKind: 1, diagnostics: [] },
    { isCancellationRequested: false },
  );
  const fix = actions.find((action) => action.title === "Use light.new");
  assert.ok(fix?.isPreferred);
  const command = fix.command;
  assert.ok(command?.arguments);
  assert.equal(reads, 1);
  return {
    registry,
    applied,
    async execute() {
      await commands[command.command](...(command.arguments ?? []));
      assert.equal(
        reads,
        2,
        "recheck the registry after invalidating the cache",
      );
    },
  };
}

test("the preferred rename fix replaces only the selected literal", async () => {
  const { execute, applied } = await offer();
  await execute();
  assert.deepEqual(applied, [
    { uri, start, end: start + "light.old".length, text: "light.new" },
  ]);
});

test("a changed redirect cancels the fix even if both destinations exist", async () => {
  const { execute, applied, registry } = await offer();
  registry.entity_renames["light.old"] = "light.other";
  await execute();
  assert.deepEqual(applied, []);
});

test("a reclaimed old ID cancels the fix", async () => {
  const { execute, applied, registry } = await offer();
  registry.entities.push({ id: "light.old" });
  await execute();
  assert.deepEqual(applied, []);
});
