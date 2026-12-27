import {
  commands,
  type ExtensionContext,
  ProgressLocation,
  type Uri,
  window,
  workspace,
} from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { ResolveSource } from "../completion/source.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import type { DocumentRef, Draft } from "../drafts/draft.ts";
import { connectionLost } from "../explore/xray/connection-lost.ts";
import { xrayReferences } from "../explore/xray/references.ts";
import type { Entity } from "../home/entities.ts";
import type { HomeData } from "../home/home-data.ts";
import type { ResolveInput } from "../navigation/entities/navigation.ts";
import { showFailure } from "../open-update.ts";
import { requireSpook } from "../too-old.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { blueprintRoles } from "./blueprint-roles.ts";
import { entityChoice } from "./entity-choice.ts";
import { entityCursor } from "./entity-cursor.ts";
import { matchRange } from "./hit-rows.ts";
import { documentQuery, type SearchMode } from "./home-search.ts";
import type { impactLocations } from "./impact-locations.ts";
import { managedSearch } from "./managed-search.ts";
import { registerNativeReferences } from "./native-references.ts";
import { pickReference, readLinked } from "./reference-picker.ts";
import { resultList } from "./result-list.ts";
import { textSearch } from "./text-search.ts";

export function registerSearch(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  entities: () => Promise<Entity[]> | undefined,
  referenceUri: DraftFiles["referenceUri"],
  sources: {
    files: DraftFiles;
    homeData?: () => HomeData | undefined;
    resolve?: ResolveSource;
    inputEntity?: ResolveInput;
    blueprints?: HomeData["blueprints"];
    linked: Pick<
      ReturnType<typeof registerLinkedEditor>,
      "at" | "collectReferences" | "references"
    >;
    // A file in the configuration folder of the connected home.
    fileOf: (path: string) => Uri | undefined;
    impact: ReturnType<typeof impactLocations>["locations"];
    selected: (node: unknown) => string | undefined;
    inspect: (
      remote: Remote,
      id: string,
      kind: "entity" | "dashboard",
    ) => Promise<void>;
  },
) {
  const { openFiles, managed } = managedSearch(lookup, sources);
  const { cursorEntity, managedCursor } = entityCursor(lookup, sources);

  async function search(remote: Remote, query: string, mode: SearchMode) {
    requireSpook(remote, "editor.search", "search");
    return window.withProgress(
      {
        location: ProgressLocation.Window,
        title: t("Searching {0}", homeName(remote)),
      },
      async () => {
        const result = await managed(
          remote,
          query,
          mode,
          () => current() === remote,
        );
        if (!result && !current()) connectionLost(remote);
        return result;
      },
    );
  }

  const { show, reveal } = resultList(
    current,
    lookup,
    referenceUri,
    sources.files,
  );
  const chooseEntity = entityChoice(current, lookup, entities, {
    cursorEntity,
    managedCursor,
    entitySource: sources.linked.at,
  });

  async function findUses(remote: Remote, ref: DocumentRef): Promise<void> {
    const { query, mode } = documentQuery(ref);
    const result = await search(remote, query, mode);
    if (result)
      await show(remote, query, result, { again: () => findUses(remote, ref) });
  }

  async function findEntity(node?: unknown) {
    const remote = current();
    if (!remote) return;
    const selected = sources.selected(node);
    if (selected) return references(remote, selected);
    if (node && !(typeof node === "object" && "scheme" in node)) return;

    const choice = await chooseEntity(remote);
    if (!choice?.id || remote !== current()) return;
    // A removed entity can still have local uses. Keep identifiers
    // from linked files local unless this home recognizes them.
    if (choice.unknown) return sources.linked.references(remote, choice.id);
    await references(remote, choice.id);
  }

  async function references(remote: Remote, id: string): Promise<void> {
    if (remote !== current()) return;
    const valid = () => current() === remote;
    const [{ result, roles }, linked, xray] = await window.withProgress(
      {
        location: ProgressLocation.Window,
        title: t("Finding references to {0}", id),
      },
      () =>
        Promise.all([
          managed(remote, id, "reference", valid).then(async (result) => {
            const roles =
              result && valid() && sources.blueprints
                ? await blueprintRoles(result, id, sources.blueprints, valid)
                : undefined;
            return { result, roles };
          }),
          // No answer counts as a part of the result that is missing.
          sources.linked
            .collectReferences(remote, id, true)
            .catch(() => undefined),
          xrayReferences(remote, id),
        ]),
    );
    if (!valid()) {
      if (!current()) connectionLost(remote);
      return;
    }
    if (!result) return;
    const pick = await pickReference(
      homeName(remote),
      id,
      { managed: result, linked: readLinked(linked), xray },
      roles,
    );
    if (!valid() || !pick) return;
    if (pick.again) return references(remote, id);
    if (pick.managed)
      return reveal(remote, pick.managed.file, matchRange(pick.managed.match));
    if (pick.xray) return sources.inspect(remote, pick.xray.id, pick.xray.kind);
    if (!pick.linked) return;
    const { uri, range: selection } = pick.linked.location;
    if (linked?.current()) {
      const doc = await workspace.openTextDocument(uri);
      if (!valid()) return;
      const text = doc.getText(selection);
      const matches = pick.linked.valid
        ? await pick.linked.valid(text)
        : text === id;
      if (
        valid() &&
        linked.current() &&
        matches &&
        doc.getText(selection) === text
      ) {
        await window.showTextDocument(doc, { preview: false, selection });
        return;
      }
    }
    void window.showInformationMessage(
      t("The linked configuration changed. Find references again."),
    );
  }

  function command(name: string, action: (node?: unknown) => Promise<void>) {
    return commands.registerCommand(name, async (node?: unknown) => {
      const remote = current();
      try {
        await action(node);
      } catch (error) {
        if (current() === remote) showFailure(error, t("Search failed."));
      }
    });
  }

  context.subscriptions.push(
    command(
      "spook.searchHome",
      textSearch(context, current, {
        lookup,
        fileOf: sources.fileOf,
        search,
        reveal,
      }),
    ),
    command("spook.entityReferences", findEntity),
  );
  registerNativeReferences(context, current, {
    lookup,
    entities,
    referenceUri,
    managed,
    cursorEntity,
    managedCursor,
    linked: sources.linked,
    impact: sources.impact,
  });
  return { findUses, references, show, reveal, openFiles };
}
