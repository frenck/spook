import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import type { CodeAction } from "vscode";

import {
  documentSections,
  type Section,
} from "../../../src/editor/configuration/sections.ts";
import { templateFlows } from "../../../src/editor/configuration/template-flows.ts";
import type { OfferHelper } from "../../../src/editor/helpers/create.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";
import { EntityRenames } from "../../../src/editor/targets/target-health.ts";
import {
  configurationTargets,
  targetReferences,
} from "../../../src/editor/targets/target-references.ts";
import { templateEntityReferences } from "../../../src/editor/targets/template-references.ts";
import { useDutch } from "../../dutch.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
 export const commands={registerCommand(id,callback){this[id]=callback}};
 export const languages={registerCodeActionsProvider(_,provider){this.provider=provider}};
 export const window={showWarningMessage(){}}, workspace={}, Disposable={from(){}};
 export const CodeActionKind={QuickFix:"quickfix"}, CodeActionTriggerKind={Invoke:1,Automatic:2};
 export class CodeAction {constructor(title,kind){this.title=title;this.kind=kind}}
 export class Range {constructor(start,end){this.start=start;this.end=end}}
 export class WorkspaceEdit {
   changes=[];
   replace(uri,{start,end},text,metadata){this.changes.push({uri,start,end,text,...(metadata&&{metadata})})}
 }
`);
const { commands, languages, window, workspace, CodeActionTriggerKind } =
  await import(stub);
const { Invoke, Automatic } = CodeActionTriggerKind;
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

const literal = `sequence:
  - action: light.turn_on
    target:
      entity_id: ['light.old', light.old] # light.old
`;
const template = `sequence:
  - wait_template: '{{ is_state(''light.old'', ''on'') }}' # light.old
  - action: light.turn_on
    target:
      entity_id: light.old
`;
const managed = "spook:/lights.yaml";
const linked = "file:///config/scripts/lights.yaml";

async function fixture(
  text: string,
  uri: string,
  renamed: boolean,
  triggerKind: number,
  offerHelper?: OfferHelper,
  parts?: Section[],
) {
  const start = text.indexOf("light.old");
  const source = { current: true };
  let onRefresh: (() => void) | undefined;
  const registry = {
    entities: [{ id: "light.new" }, { id: "light.other" }],
    entity_renames: { "light.old": "light.new" } as Record<string, string>,
    devices: [],
    areas: [],
    floors: [],
    labels: [],
  };
  if (!renamed) delete registry.entity_renames["light.old"];
  let reads = 0;
  const data = homeData(
    {
      async request<T>(type: string) {
        if (type === "get_states") return [] as T;
        assert.equal(type, "spook/editor/target_registry");
        if (++reads === 2) onRefresh?.();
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
      kind: uri === managed ? "script" : { domain: "script" },
      current: () => source.current,
      templates: templateEntityReferences(text, "script"),
      refs: parts
        ? configurationTargets(parts)
        : targetReferences(text, "script"),
    }),
    () => renames,
    offerHelper,
  );
  const diagnostic = {
    ...(text === template && uri === managed
      ? { source: "Spook templates", code: "template.renamed" }
      : {
          source: "Spook",
          code: renamed ? "target.renamed" : "target.missing",
        }),
    range: { start, end: start + "light.old".length },
  };
  const actions: CodeAction[] = await languages.provider.provideCodeActions(
    doc,
    { start, end: start },
    {
      triggerKind,
      diagnostics: [
        diagnostic,
        { ...diagnostic, source: "Other" },
        {
          ...diagnostic,
          range: { start: start - 1, end: diagnostic.range.end + 1 },
        },
      ],
    },
    { isCancellationRequested: false },
  );
  assert.equal(reads, 1);
  return {
    doc,
    registry,
    diagnostic,
    actions,
    applied,
    renames,
    onRefresh(
      callback: (
        doc: { version: number },
        source: { current: boolean },
      ) => void,
    ) {
      onRefresh = () => callback(doc, source);
    },
    async execute(action: CodeAction) {
      const command = action?.command;
      assert.ok(command?.arguments);
      await commands[command.command](...command.arguments);
      assert.equal(
        reads,
        2,
        "recheck the registry after invalidating the cache",
      );
    },
  };
}

async function offer(text = literal, uri = managed) {
  const host = await fixture(text, uri, true, Automatic);
  const { actions, diagnostic, applied } = host;
  if (text === template)
    assert.deepEqual(
      actions.map((action) => action.title),
      [
        "Use light.new instead of light.old",
        "Review replacing light.old with light.new…",
      ],
    );
  const fix = actions.find(
    (action) => action.title === "Use light.new instead of light.old",
  );
  assert.ok(fix?.isPreferred);
  assert.deepEqual(fix.diagnostics, [diagnostic]);
  assert.equal(
    fix.edit,
    undefined,
    "a native edit would bypass registry verification",
  );
  assert.deepEqual(applied, []);
  const preview = actions.find(
    (action) => action.title === "Review replacing light.old with light.new…",
  );
  assert.ok(preview);
  assert.ok(!preview.isPreferred);
  assert.deepEqual(preview.diagnostics, [diagnostic]);
  assert.equal(preview.edit, undefined);
  return { ...host, preview, execute: (action = fix) => host.execute(action) };
}

test("explicit missing target fixes offer review of one picked occurrence alongside the direct choice", async () => {
  const title = "Review a replacement for light.old…";
  for (const [renamed, trigger] of [
    [true, Invoke],
    [false, Automatic],
  ] as const) {
    const { actions } = await fixture(literal, managed, renamed, trigger);
    assert.ok(!actions.some((action) => action.title === title));
  }
  for (const review of [false, true]) {
    const host = await fixture(literal, managed, false, Invoke);
    const action = host.actions[review ? 1 : 0];
    assert.equal(action.title, review ? title : "Replace light.old…");
    assert.equal(action.edit, undefined);
    window.showQuickPick = (items: { id: string }[]) =>
      items.find(({ id }) => id === "light.other");
    await host.execute(action);
    const start = literal.indexOf("light.old");
    assert.deepEqual(host.applied, [
      {
        uri: managed,
        start,
        end: start + "light.old".length,
        text: "light.other",
        ...(review && {
          metadata: {
            label: "light.old → light.other",
            needsConfirmation: true,
          },
        }),
      },
    ]);
  }
});

const reused = `sequence:
  - action: light.turn_on
    target: &lamps
      entity_id: light.old
  - action: light.turn_off
    target: *lamps
  - action: light.toggle
    target:
      entity_id: [light.old, light.old]
`;

test("a fix inside an anchor would change every alias of it, so it is refused", async () => {
  for (const uri of [managed, linked]) {
    const host = await fixture(reused, uri, true, Invoke);
    const warned: string[] = [];
    window.showWarningMessage = (message: string) => warned.push(message);
    for (const action of host.actions.slice(0, 2)) {
      assert.match(action.title, /light\.old/);
      const { command, arguments: given } = action.command!;
      await commands[command](...given!);
    }
    assert.deepEqual(
      warned,
      Array(2).fill("Edit anchored or tagged YAML manually."),
    );
    assert.deepEqual(host.applied, []);
  }
});

test("replacing every occurrence leaves the ones inside an anchor", async () => {
  // The anchored one is last here, so the fix is about the others.
  const [head, ...steps] = reused.split(/^(?= {2}- )/m);
  const text = head + [steps[2], steps[0], steps[1]].join("");
  const host = await fixture(text, linked, false, Invoke);
  const all = host.actions.find(({ title }) => title.includes("all"));
  assert.equal(
    all?.title,
    "Review replacing all 2 occurrences of light.old in this file…",
  );
  window.showQuickPick = (items: { id: string }[]) =>
    items.find(({ id }) => id === "light.new");
  await host.execute(all);
  assert.deepEqual(
    host.applied.map((edit) => (edit as { start: number }).start),
    [...text.matchAll(/light\.old/g)].slice(0, 2).map(({ index }) => index),
  );
});

test("creating a helper is first only when nothing looks like it", async () => {
  const title = "Create This Helper…";
  const offered: unknown[] = [];
  const helper =
    (first: boolean): OfferHelper =>
    (id, existing) => {
      offered.push([id, existing.map((item) => item.id)]);
      return { action: { title }, first };
    };
  const titles = async (first: boolean, renamed = false, text = literal) =>
    (await fixture(text, managed, renamed, Invoke, helper(first))).actions.map(
      (action) => action.title,
    );

  const first = await titles(true);
  assert.deepEqual(first.slice(0, 2), [title, "Replace light.old…"]);
  assert.deepEqual(offered, [["light.old", ["light.new", "light.other"]]]);

  const later = await titles(false);
  assert.equal(later[0], "Replace light.old…");
  assert.equal(later.indexOf(title), 2);

  // A template has no other fix for it.
  assert.deepEqual(await titles(true, false, template), [title]);

  // What got another ID is still there.
  assert.ok(!(await titles(true, true)).includes(title));
});

test("a target removed while the picker is open cannot enter preview", async () => {
  const host = await fixture(literal, managed, false, Invoke);
  window.showQuickPick = (items: { id: string }[]) =>
    items.find(({ id }) => id === "light.other");
  host.onRefresh(() => host.registry.entities.pop());
  await host.execute(host.actions[1]);
  assert.deepEqual(host.applied, []);
});

test("the preferred rename fix replaces only the selected literal", async () => {
  const start = literal.indexOf("light.old");
  const { execute, applied } = await offer();
  await execute();
  assert.deepEqual(applied, [
    { uri: managed, start, end: start + "light.old".length, text: "light.new" },
  ]);
});

test("a fix works wherever the problem was found, also in packages and templates", async () => {
  const flow =
    "triggers:\n      - trigger: state\n        entity_id: light.old\n";
  const document = (text: string) => ({ version: 1, getText: () => text });
  const packages = "hall:\n  automation:\n    - alias: Hall\n      " + flow;
  const templates = "template:\n  - sensor: []\n    " + flow;
  for (const [text, parts] of [
    [packages, documentSections(document(packages), "packages")],
    [templates, templateFlows(document(templates), "root")],
  ] as const) {
    const host = await fixture(text, linked, true, Automatic, undefined, [
      ...parts,
    ]);
    await host.execute(host.actions[0]);
    const start = text.indexOf("light.old");
    assert.deepEqual(host.applied, [
      { uri: linked, start, end: start + 9, text: "light.new" },
    ]);
  }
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

for (const uri of [managed, linked]) {
  test(`only the confirmed rename is offered for a Jinja literal in ${uri}`, async () => {
    const { execute, applied } = await offer(template, uri);
    await execute();
    const start = template.indexOf("light.old");
    assert.deepEqual(applied, [
      { uri, start, end: start + "light.old".length, text: "light.new" },
    ]);
  });
}

test("a draft edit during template rename verification cancels the fix", async () => {
  const host = await offer(template);
  host.onRefresh((doc) => doc.version++);
  await host.execute();
  assert.deepEqual(host.applied, []);
});

test("unlinking the folder during template rename verification cancels the fix", async () => {
  const host = await offer(template, linked);
  host.onRefresh((_, source) => {
    source.current = false;
  });
  await host.execute();
  assert.deepEqual(host.applied, []);
});

test("a live observation cannot restore a redirect withdrawn by the registry", async () => {
  const host = await offer(template);
  host.renames.observe({
    data: {
      action: "update",
      old_entity_id: "light.old",
      entity_id: "light.new",
    },
  });
  delete host.registry.entity_renames["light.old"];
  await host.execute();
  assert.deepEqual(host.applied, []);
});

test("bulk replacement previews both IDs and requests review of each literal", async () => {
  const { actions, applied } = await offer();
  const command = actions.find((action) =>
    action.title.includes("all 2 occurrences"),
  )?.command;
  assert.ok(command?.arguments);
  const descriptions: string[] = [];
  window.showQuickPick = (items: { description: string }[]) => {
    descriptions.push(...items.map((item) => item.description));
    return items[0];
  };
  await commands[command.command](...command.arguments);
  assert.deepEqual(descriptions, [
    "light.old → light.new",
    "light.old → light.other",
  ]);
  assert.deepEqual(
    applied,
    [literal.indexOf("light.old"), literal.indexOf(", light.old") + 2].map(
      (start) => ({
        uri: managed,
        start,
        end: start + "light.old".length,
        text: "light.new",
        metadata: {
          label: "light.old → light.new · 2 occurrences",
          needsConfirmation: true,
        },
      }),
    ),
  );
});

for (const text of [literal, template]) {
  test(`review only the selected ${text === literal ? "YAML" : "Jinja"} literal after registry verification`, async () => {
    const host = await offer(text, linked);
    await host.execute(host.preview);
    const start = text.indexOf("light.old");
    assert.deepEqual(host.applied, [
      {
        uri: linked,
        start,
        end: start + "light.old".length,
        text: "light.new",
        metadata: { label: "light.old → light.new", needsConfirmation: true },
      },
    ]);
  });
}

test("a stale rename cannot open a preview", async () => {
  const host = await offer();
  host.registry.entity_renames["light.old"] = "light.other";
  await host.execute(host.preview);
  assert.deepEqual(host.applied, []);
});

const two = `sequence:
  - wait_template: "{{ is_state('light.gone', 'on') }}"
  - action: light.turn_on
    target:
      entity_id: [light.old, light.old, light.other]
`;
const every = "Replace 2 Missing Items…";

test("two missing things get one fix that goes through both", async () => {
  for (const uri of [managed, linked])
    for (const renamed of [false, true]) {
      const { actions } = await fixture(two, uri, renamed, Automatic);
      const fixes = actions.filter(({ title }) => title === every);
      assert.equal(fixes.length, 1);
      assert.ok(!fixes[0].isPreferred);
      assert.deepEqual(fixes[0].command, {
        title: every,
        command: "spook.replaceMissing",
        arguments: [uri],
      });
    }
});

test("one missing thing on more lines keeps its own fixes only", async () => {
  const { actions } = await fixture(literal, managed, false, Automatic);
  assert.ok(!actions.some(({ title }) => title.includes("Missing")));
});

test("the light bulb is on a missing entity in a template as well", async () => {
  const { doc } = await fixture(two, managed, false, Automatic);
  const start = two.indexOf("light.gone");
  const range = { start, end: start + "light.gone".length };
  const offered = async (diagnostic: object) =>
    (
      (await languages.provider.provideCodeActions(
        doc,
        { start, end: start },
        { triggerKind: Automatic, diagnostics: [{ ...diagnostic, range }] },
        { isCancellationRequested: false },
      )) as CodeAction[] | undefined
    )?.map(({ title }) => title);

  assert.deepEqual(await offered({ source: "Spook templates" }), [every]);
  assert.equal(
    await offered({ source: "Spook templates", code: "template.state" }),
    undefined,
  );
});

test("the titles of the fixes are translated", async (context) => {
  useDutch(context);
  const { actions } = await fixture(two, managed, true, Automatic);
  const titles = actions.map(({ title }) => title);
  assert.ok(titles.includes("Gebruik light.new in plaats van light.old"));
  assert.ok(titles.includes("Vervang light.old…"));
  assert.ok(titles.includes("Vervang 2 ontbrekende items…"));
});
