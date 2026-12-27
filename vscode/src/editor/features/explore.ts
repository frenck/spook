import { commands, window, workspace } from "vscode";

import { t } from "../../i18n.ts";
import { openReportedLocation } from "../configuration/reported-location.ts";
import { registerDiagnostics } from "../diagnostics/diagnostics.ts";
import { repairSelection } from "../diagnostics/repair-selection.ts";
import { registerEntities } from "../explore/entity-editor.ts";
import { inspectAttributes } from "../explore/inspection/inspector.ts";
import { revealEvidence } from "../explore/xray/reveal.ts";
import { attributeTarget } from "../hover/attribute-link.ts";
import type { HomeFollower } from "../live-home.ts";
import { registerLogNavigation } from "../logs/log-navigation.ts";
import { entityLocator } from "../navigation/entities/locate.ts";
import { entityNavigation } from "../navigation/entities/navigation.ts";
import { registerEntitySummary } from "../navigation/entities/summary.ts";
import { registerSceneRoom } from "../scenes/register.ts";
import { scriptAction } from "../scripts/identities.ts";
import {
  tryMacroCommand,
  tryMacroTitle,
} from "../templates/macros/try-editor.ts";
import { userOpener } from "../used-by/open-user.ts";
import { registerUsedBy } from "../used-by/register.ts";
import type { registerConfigurationFiles } from "./configuration.ts";
import type { registerRuns } from "./runs.ts";
import type { registerSearching } from "./search.ts";
import type { Shared } from "./shared.ts";

type Groups = {
  configuration: ReturnType<typeof registerConfigurationFiles>;
  runs: ReturnType<typeof registerRuns>;
  searching: ReturnType<typeof registerSearching>;
};

// The entities of the home, what uses them, and what is wrong in the home.
export function registerExplore(
  {
    context,
    api,
    home: { current, away, data },
    files,
    projects,
    linked,
    relinked,
    filesChanged,
    opening: { openReference, openSelection },
    sources: { resolveSource },
    welcomeVisible,
  }: Shared,
  { configuration: { folders }, runs, searching }: Groups,
) {
  const { lookup } = files;
  const diagnostics = registerDiagnostics(
    context,
    (location, valid) =>
      openReportedLocation(
        projects,
        linked.linked,
        location,
        valid,
        folders.fileOf,
      ),
    async (remote, ref, valid) => {
      const selection = await repairSelection(remote, ref);
      if (!valid()) return;
      if (selection) return void (await openSelection(selection, valid));

      void window.showInformationMessage(
        t(
          "Spook couldn’t identify a single editable source for this repair. Check the item in Home Assistant.",
        ),
      );
    },
    (visible) => welcomeVisible?.(visible, "spook"),
  );
  const sceneRoom = registerSceneRoom(context, { current, away, lookup });

  const summary = registerEntitySummary(context, current, (remote, id) =>
    entities.inspectReference(remote, id),
  );
  const definitions = entityNavigation(
    projects,
    linked.linked,
    current,
    resolveSource,
    summary.location,
    searching.inputEntity,
  );
  const entities = registerEntities(context, current, resolveSource, {
    welcomeVisible,
    inputEntity: searching.inputEntity,
    async evidence(remote, owner, target, direct) {
      const connected = () => remote === current();
      if (!connected()) return;
      const item = await api.open(remote.home, owner);
      if (!connected()) return;
      const uri = await files.attach(remote.home, owner, item);
      if (!connected()) return;
      const doc = await files.openRegistered(uri);
      const action = await scriptAction(data(), target.id);
      if (!connected()) return;
      await revealEvidence(doc, owner, target, connected, direct, action);
    },
    original: (uri) => lookup(uri)?.original,
    runs: runs.investigate,
    why: runs.why.ask,
    whyNot: runs.why.askNot,
    automation(uri) {
      const draft = lookup(uri);
      if (draft?.kind === "automation" && !draft.isNew) return draft.ref.id;
    },
    references: searching.search.references,
    open: (remote, ref) => openReference(remote, ref),
    hasFolders: linked.hasFolders,
    linked: linked.linked,
    data,
    localReferences: linked.references,
    async openDefinition(remote, id, action) {
      const known = data();
      if (!known || current() !== remote) return;
      const found = action
        ? await definitions.findScript(remote, action)
        : await definitions.find(remote, known, id);
      if (current() !== remote) return;
      if (!found) {
        void window.showInformationMessage(
          t(
            "Could not match {0} to a single YAML definition in the linked folders.",
            id,
          ),
        );
        return;
      }
      const doc = await workspace.openTextDocument(found.location.uri);
      if (found.current())
        await window.showTextDocument(doc, {
          selection: found.location.range,
          preview: false,
        });
    },
  });
  relinked.event(entities.refreshLinks);

  const usedBy = registerUsedBy({
    current,
    away,
    data,
    lookup,
    projects,
    linked: linked.linked,
    open: userOpener({
      current,
      away,
      lookup,
      openReference: (remote, ref, key) =>
        openReference(remote, ref, { key, reveal: false }),
      openLoaded: (remote, ref, key) =>
        openSelection({ home: remote.home, ref, file: { key } }),
    }),
    macroCommand: { command: tryMacroCommand, title: tryMacroTitle },
  });
  filesChanged.event(usedBy.refresh);

  context.subscriptions.push(
    definitions.provider,
    usedBy,
    ...registerLogNavigation({
      current,
      data,
      linked: linked.linked,
      fileOf: folders.fileOf,
      origin: diagnostics.logOrigin,
      locate: entityLocator({ api, files, definitions, summary }),
    }),
    commands.registerCommand(
      "spook.inspectHoverAttributes",
      async (handle: unknown) => {
        const remote = current();
        const id = attributeTarget(handle, data());
        if (!remote || !id) return;
        const active = () => current() === remote;
        try {
          await inspectAttributes(remote, id, active);
        } catch {
          if (active())
            void window.showWarningMessage(
              t("Could not inspect attributes for {0}.", id),
            );
        }
      },
    ),
  );

  const follower: HomeFollower = {
    leave() {
      summary.clear();
      sceneRoom.clear();
    },
    changeHome({ remote, away: lost, data: known, home }) {
      diagnostics.update(remote, lost);
      entities.connect(remote, known, lost);
      usedBy.changeHome(remote, home);
    },
    homeStarted(remote) {
      diagnostics.update(remote);
      entities.registryChanged();
      usedBy.homeChanged();
    },
    heard(type) {
      if (type.endsWith("_registry_updated")) entities.registryChanged();
      if (
        type.startsWith("service_") ||
        type === "automation_reloaded" ||
        type === "lovelace_updated" ||
        type === "entity_registry_updated"
      )
        usedBy.homeChanged();
    },
    saved: () => usedBy.homeChanged(),
  };

  return {
    follower,
    diagnostics,
    entities,
    definitions,
    // A row of a view, or a link in a hover.
    selectedEntity: (node: unknown) =>
      entities.selected(node) ?? attributeTarget(node, data()),
  };
}
