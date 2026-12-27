import {
  type ExtensionContext,
  languages,
  type Uri,
  window,
  workspace,
} from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { type CompletionSource, yamlSelector } from "../completion/source.ts";
import type { registerLinkedEditor } from "../configuration/linked-editor.ts";
import { partEntities } from "../dashboards/part-entities.ts";
import type { Draft } from "../drafts/draft.ts";
import { sourceEntity } from "../explore/entity-at.ts";
import { xrayReferences } from "../explore/xray/references.ts";
import type { Entity } from "../home/entities.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import type { entityCursor } from "./entity-cursor.ts";
import type { impactLocations } from "./impact-locations.ts";
import type { managedSearch } from "./managed-search.ts";
import { managedLocations } from "./reference-locations.ts";
import { nothingFound, readLinked } from "./reference-picker.ts";

// Adds what the home knows to Find All References of VS Code itself.
export function registerNativeReferences(
  context: ExtensionContext,
  current: () => Remote | undefined,
  sources: ReturnType<typeof entityCursor> & {
    lookup: (uri: Uri) => Draft | undefined;
    entities: () => Promise<Entity[]> | undefined;
    referenceUri: DraftFiles["referenceUri"];
    managed: ReturnType<typeof managedSearch>["managed"];
    linked: Pick<
      ReturnType<typeof registerLinkedEditor>,
      "at" | "collectReferences"
    >;
    impact: ReturnType<typeof impactLocations>["locations"];
  },
) {
  const {
    lookup,
    entities,
    referenceUri,
    managed,
    cursorEntity,
    managedCursor,
    linked,
    impact,
  } = sources;

  async function nativeReferences(
    remote: Remote,
    id: string,
    valid: () => boolean,
    includeLinked: boolean,
  ) {
    if (!valid()) return;
    // X-ray only browses for trusted workspaces on homes that report it.
    const browse = workspace.isTrusted && can(remote, "xray.browse");
    // Linked files without an answer count as a part that is missing.
    const [result, found, xray] = await Promise.all([
      managed(remote, id, "reference", valid),
      includeLinked
        ? linked.collectReferences(remote, id).catch(() => undefined)
        : undefined,
      browse ? xrayReferences(remote, id) : undefined,
    ]);
    if (!result || !valid()) return;
    const mapped = await managedLocations(
      remote.home,
      result.hits,
      lookup,
      referenceUri,
      valid,
    );
    if (!mapped || !valid()) return;
    const { locations } = mapped;
    const linkedHits = includeLinked ? readLinked(found) : undefined;
    if (linkedHits)
      locations.push(...linkedHits.hits.map((hit) => hit.location));
    let truncated =
      result.truncated || mapped.truncated || !!linkedHits?.truncated;
    if (xray && valid()) {
      // Impact returns one location per hit. Fewer means its report cap
      // was reached.
      const uses = impact(remote, id, xray.hits, !includeLinked);
      locations.push(...uses);
      truncated ||= xray.truncated || uses.length < xray.hits.length;
    }
    if (truncated)
      void window.showWarningMessage(
        locations.length
          ? t("Only some matching Home Assistant references are shown.")
          : nothingFound(id, homeName(remote), {
              managed: result,
              linked: linkedHits,
              xray,
            }).message,
      );
    return locations;
  }

  async function linkedEntity(source: CompletionSource, offset: number) {
    const relative = offset - source.start;
    if (source.kind === "dashboard")
      return partEntities(source.text).find(
        (ref) =>
          ref.kind === "entity" && ref.start <= relative && relative <= ref.end,
      )?.value;
    if (source.blueprintInput)
      return source
        .blueprintEntities?.()
        .find(
          (ref) => ref.start <= offset && offset <= ref.start + ref.id.length,
        )?.id;
    return cursorEntity(
      sourceEntity(source, relative),
      source.text,
      relative,
      false,
    );
  }

  function asksHome() {
    return (
      workspace.isTrusted &&
      workspace.getConfiguration("spook.checks").get("askHome", true)
    );
  }

  context.subscriptions.push(
    languages.registerReferenceProvider(
      { scheme: "spook" },
      {
        async provideReferences(doc, position, _options, token) {
          const remote = current();
          if (
            !remote ||
            lookup(doc.uri)?.home !== remote.home ||
            !can(remote, "editor.search")
          )
            return;
          const version = doc.version;
          const stale = () =>
            token.isCancellationRequested ||
            current() !== remote ||
            doc.isClosed ||
            doc.version !== version;
          try {
            const cursor = await managedCursor(doc, position, () => !stale());
            if (!cursor?.valid() || !cursor.id) return;
            return await nativeReferences(
              remote,
              cursor.id,
              cursor.valid,
              true,
            );
          } catch {
            if (!stale())
              void window.showWarningMessage(
                t("Could not check references in Home Assistant."),
              );
            return;
          }
        },
      },
    ),
    languages.registerReferenceProvider(yamlSelector, {
      async provideReferences(doc, position, _context, token) {
        const remote = current();
        if (doc.uri.scheme === "spook" || !remote) return;
        if (!can(remote, "editor.search")) return;
        const version = doc.version;
        const active = () =>
          !token.isCancellationRequested &&
          !doc.isClosed &&
          doc.version === version &&
          current() === remote &&
          asksHome();
        if (!active()) return;
        const offset = doc.offsetAt(position);
        const source = await linked.at(doc, offset);
        if (!source?.data) return;
        const valid = () => active() && source.current();
        if (!valid()) return;
        const id = await linkedEntity(source, offset);
        if (!id || !valid()) return;
        // Only look for what the home knows for sure.
        const catalog = await entities()?.catch(() => undefined);
        if (!valid() || !catalog?.some((entry) => entry.id === id)) return;
        // The configuration provider already contributes the local locations.
        // Those alone would look like all there is.
        try {
          return await nativeReferences(remote, id, valid, false);
        } catch {
          if (valid())
            void window.showWarningMessage(
              t("Could not check references in Home Assistant."),
            );
          return;
        }
      },
    }),
  );
}
