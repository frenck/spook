import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

import type { Away } from "../../src/connection/away.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { fakeRemote } from "../home.ts";
import { recorder } from "./recorder.ts";

// Who hears what, and in which order. Every feature is a stand-in here.

const typing: ((event: object) => void)[] = [];
const closing: (() => void)[] = [];
fakeVscode({
  env: { language: "en" },
  window: {
    onDidChangeActiveTextEditor() {},
    onDidChangeTextEditorSelection() {},
  },
  workspace: {
    onDidChangeTextDocument: (heard: (event: object) => void) =>
      typing.push(heard),
    onDidCloseTextDocument: (heard: () => void) => closing.push(heard),
  },
});

const { call, during, given, named, replaceImports } = recorder();
// The modules that put the features together, and nothing they work with.
const editor = new URL("../../src/editor/", import.meta.url);
const groups = readdirSync(new URL("features", editor));
replaceImports(
  [
    "documents.ts",
    "live-home.ts",
    ...groups.map((name) => "features/" + name),
  ].map((path) => new URL(path, editor)),
);
const { registerDocuments } = await import("../../src/editor/documents.ts");

const house = fakeRemote();
const back = fakeRemote();
const cabin = fakeRemote({ home: "https://cabin.example/" });
const lost: Away = { home: house.home, state: "reconnecting" };
for (const [name, value] of Object.entries({ house, back, cabin, lost }))
  call(name, value);

const { updateLiveHome } = registerDocuments({ subscriptions: [] } as any, {
  ...named("options"),
  handoff: named("handoff"),
});

// What a home leaves behind when another one comes, or none at all.
const left = (home: string) => [
  "impactLocations.clear()",
  "registerEntitySummary.clear()",
  "registerSceneRoom.clear()",
  "registerTemplateInspection()",
  "registerTryMacro.clear()",
  "registerScratchpad.goodbye()",
  "registerMakeBlueprint.refresh()",
  "registerBlueprintPreview()",
  "forgetTokens()",
  `previousRevisions.clear(${home})`,
  "lostSaves.clear()",
  "registerMissingReplacement()",
  "registerHelperCreation.clear()",
];

// What happens at every change of the connection. `remote` is the home that is
// there now, `away` the one that dropped out, and `home` the address of either.
function changed({
  remote = "undefined",
  away = "undefined",
  home = '"https://house.example/"',
  same = false,
  watched = true,
}) {
  const connected = remote !== "undefined";
  const data = connected ? "homeData" : "undefined";
  return [
    ...(watched ? ["watchHome()", "homeData.platforms.dispose()"] : []),
    ...(connected
      ? [
          `homeData(client, capabilities, "en")`,
          `draftCatalog(homeData, ${home}, function, registerFiles.lookup)`,
        ]
      : []),
    `registerOperations.changeHome(${remote}, ${away})`,
    `registerExplorer(${remote}, ${connected ? "homeData.icons" : data}, ${away})`,
    `registerRecentRuns(${away})`,
    `registerActionBrowser.connect(${remote}, ${data}, ${away})`,
    ...(away === "undefined"
      ? [`registerIconExplorer.connect(${remote}, ${data})`]
      : []),
    "registerReplacement()",
    `handoff(${remote})`,
    `registerConfigurationFolders.update(${remote}, ${away})`,
    `registerLinkedEditor.changeHome(${data})`,
    "registerConfiguration.recheck()",
    `registerDiagnostics.update(${remote}, ${away})`,
    `registerEntities.connect(${remote}, ${data}, ${away})`,
    `registerUsedBy.changeHome(${remote}, ${home})`,
    `registerSummary.changeHome(${same})`,
    `registerAutomationSimulation(${home})`,
    `registerTry.changeHome(${remote}, ${home})`,
    "registerScratchpad.changeHome()",
    `registerDashboardPreview(${home})`,
    "registerDebugger()",
    "registerRunTimeline()",
    `registerOutline(${away})`,
    `registerWhy.changeHome(${remote}, ${home})`,
    "registerValidation.refresh()",
    "registerFileValidation.reset()",
    "registerInspection.stop()",
    "registerLocalDrafts.refresh()",
    "oldDraftNotice.refresh()",
    `documentSync.changeHome(${remote})`,
    "registerCompetingEdits.refresh()",
    "previousRevisions.recall(undefined)",
    "saveLanding.refresh()",
    "registerAutomationSwitch.refresh()",
    `registerIgnore.changeHome(${remote}, ${home})`,
    `registerHelperHints.changeHome(${remote}, ${home})`,
    `registerTargetProblems.${away === "undefined" ? "update" : "hold"}()`,
    `registerTargetNames.${same ? "refresh" : "forget"}()`,
    ...(connected ? ["watchHome(client, homeData, function)"] : []),
    "registerPractice.homeChanged()",
    `registerLiveEditor.changeHome(${remote}, ${away !== "undefined"})`,
    `registerYamlEditor.changeHome(${remote})`,
    `lostSaves.changeHome(${remote})`,
    `registerHelperCreation.changeHome(${remote})`,
  ];
}

const explorer = [
  "registerExplorer(house, homeData.icons, undefined)",
  "registerRecentRuns(undefined)",
];

for (const { client } of [house, back, cabin]) {
  call("client", client);
  call("capabilities", client.result.capabilities);
}

test("what was read of a text goes when it changes or closes", async () => {
  const type = (scheme: string, contentChanges: object[]) =>
    during(() => {
      for (const heard of typing)
        heard({ document: { uri: { scheme } }, contentChanges });
    });

  assert.deepEqual(await type("file", [{}]), ["forgetTokens()"]);
  assert.deepEqual(await type("spook", [{}]), ["forgetTokens()"]);
  // A document that is saved changes nothing, and a log is not YAML.
  assert.deepEqual(await type("file", []), []);
  assert.deepEqual(await type("output", [{}]), []);
  assert.deepEqual(await during(() => closing.forEach((heard) => heard())), [
    "forgetTokens()",
  ]);
});

test("a home connects", async () => {
  assert.deepEqual(await during(() => updateLiveHome(house)), [
    "tellSidebar(undefined)",
    ...left("undefined"),
    ...changed({ remote: "house", watched: false }),
  ]);
});

test("a home has started", async () => {
  assert.deepEqual(await during(() => updateLiveHome(house)), [
    "tellSidebar(undefined)",
    "homeData.invalidateTargets()",
    "homeData.invalidateActions()",
    "homeData.dashboard.invalidate()",
    ...explorer,
    "registerActionBrowser.refresh()",
    "registerDiagnostics.update(house)",
    "registerEntities.registryChanged()",
    "registerUsedBy.homeChanged()",
    "registerValidation.refreshScriptNotes()",
    "registerLiveEditor.homeStarted()",
    "registerYamlEditor.forgetTemplateAnswers()",
    "registerYamlEditor.refreshActions()",
    "registerLocalDrafts.refresh()",
    "lostSaves.changeHome(house)",
    "registerTargetProblems.update()",
    "registerTargetNames.refresh()",
    "registerHelperCreation.changeHome(house)",
  ]);
});

test("something changes in a home", async () => {
  const [, , happens] = given("watchHome");
  const hears = (type: string) => during(() => happens(type, "event"));

  assert.deepEqual(await hears("service_registered"), [
    "registerActionBrowser.refresh()",
    "registerOperations.servicesChanged()",
    "registerUsedBy.homeChanged()",
    "registerYamlEditor.forgetTemplateAnswers()",
    "registerYamlEditor.refreshActions()",
    'registerLocalDrafts.incoming("service_registered", "event")',
    'documentSync.refresh("service_registered", "event")',
    'registerTargetProblems.update("service_registered", "event")',
  ]);
  assert.deepEqual(await hears("lovelace_updated"), [
    "registerUsedBy.homeChanged()",
    'registerLocalDrafts.incoming("lovelace_updated", "event")',
    'documentSync.refresh("lovelace_updated", "event")',
    'registerTargetProblems.update("lovelace_updated", "event")',
  ]);
  assert.deepEqual(await hears("entity_registry_updated"), [
    "registerEntities.registryChanged()",
    "registerUsedBy.homeChanged()",
    "registerYamlEditor.forgetTemplateAnswers()",
    "registerYamlEditor.refreshVisible()",
    'registerLocalDrafts.incoming("entity_registry_updated", "event")',
    'documentSync.refresh("entity_registry_updated", "event")',
    'registerTargetProblems.update("entity_registry_updated", "event")',
    "registerTargetNames.refresh()",
  ]);
  assert.deepEqual(await hears("repairs_issue_registry_updated"), [
    "registerEntities.registryChanged()",
    'registerLocalDrafts.incoming("repairs_issue_registry_updated", "event")',
    'documentSync.refresh("repairs_issue_registry_updated", "event")',
    'registerTargetProblems.update("repairs_issue_registry_updated", "event")',
    'registerIgnore.changed("event")',
    "registerTargetNames.refresh()",
  ]);
});

test("this window saves something", async () => {
  const [{ refreshExplorer }] = given("draftEdits");

  assert.deepEqual(await during(() => refreshExplorer(false)), [
    ...explorer,
    "registerUsedBy.homeChanged()",
    "registerRunTimeline()",
    "registerYamlEditor.forgetTemplateAnswers()",
  ]);
  assert.deepEqual(await during(() => refreshExplorer(true)), [
    "homeData.invalidateActions()",
    "registerActionBrowser.refresh()",
    ...explorer,
    "registerUsedBy.homeChanged()",
    "registerRunTimeline()",
    "registerValidation.refreshScriptNotes()",
    "registerYamlEditor.forgetTemplateAnswers()",
    "registerYamlEditor.refreshActions()",
  ]);
});

test("the configuration files change", async () => {
  const [, , { changed: relinked }] = given("registerLinkedEditor");
  const [, , { onChange, onRefresh }] = given("registerConfiguration");
  const read = [
    "registerNavigationChecks(undefined)",
    "registerTargetProblems.refreshConfiguration()",
    "registerHelperHints.refresh()",
    "registerLiveEditor.refreshFiles(undefined)",
    "registerYamlEditor.refreshConfiguration(undefined)",
    "registerOutline(undefined)",
    "registerUsedBy.refresh(undefined)",
  ];

  assert.deepEqual(await during(relinked), [
    "registerTargetNames.refresh(undefined)",
    "registerFileValidation.reset()",
    "registerLiveEditor.stopFiles()",
    "registerConfiguration.recheck(undefined)",
    "registerCompetingEdits.refresh(undefined)",
    "registerEntities.refreshLinks(undefined)",
    ...read,
  ]);
  assert.deepEqual(await during(onChange), [
    "registerYamlEditor.refreshFileTemplates()",
    ...read,
  ]);
  assert.deepEqual(await during(onRefresh), [
    "registerTargetNames.refresh()",
    "registerLinkedEditor.refreshStatus()",
    "editorContext.updateTemplate()",
    "registerFileValidation.refresh()",
  ]);
});

test("a home drops out, is tried again, and comes back", async () => {
  assert.deepEqual(await during(() => updateLiveHome(undefined, lost)), [
    "tellSidebar(lost)",
    ...changed({ away: "lost", same: true }),
  ]);

  const again: Away = { ...lost, state: "unanswered" };
  call("again", again);
  assert.deepEqual(await during(() => updateLiveHome(undefined, again)), [
    "tellSidebar(again)",
  ]);

  assert.deepEqual(await during(() => updateLiveHome(back)), [
    "tellSidebar(undefined)",
    ...changed({ remote: "back", same: true, watched: false }),
  ]);
});

test("another home comes, and then none", async () => {
  assert.deepEqual(await during(() => updateLiveHome(cabin)), [
    "tellSidebar(undefined)",
    ...left('"https://house.example/"'),
    ...changed({ remote: "cabin", home: '"https://cabin.example/"' }),
  ]);
  assert.deepEqual(await during(() => updateLiveHome()), [
    "tellSidebar(undefined)",
    ...left('"https://cabin.example/"'),
    ...changed({ home: "undefined" }),
  ]);
});
