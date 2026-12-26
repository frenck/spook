import type { TextDocument, Uri } from "vscode";

import { mapping } from "../../protocol/values.ts";
import type { Draft } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";
import { scriptDraftFields } from "./draft-fields.ts";
import { directScript } from "./identities.ts";

type Fields = ReturnType<typeof scriptDraftFields>;
const cache = new WeakMap<
  TextDocument,
  { version: number; original?: string; fields: Fields; removed: string[] }
>();

function fieldChange(doc: TextDocument, original: string | undefined) {
  const prior = cache.get(doc);
  if (prior && prior.version === doc.version && prior.original === original)
    return prior;
  const text = doc.getText();
  let fields = text !== original ? scriptDraftFields(text) : undefined;
  const removed: string[] = [];
  if (fields && original !== undefined) {
    const base = scriptDraftFields(original);
    if (JSON.stringify(fields) === JSON.stringify(base)) fields = undefined;
    else if (base)
      for (const id of Object.keys(base))
        if (!Object.hasOwn(fields, id)) removed.push(id);
  }
  const change = { version: doc.version, original, fields, removed };
  cache.set(doc, change);
  return change;
}

export function changedFields(doc: TextDocument, original: string | undefined) {
  return fieldChange(doc, original).fields;
}

// Only managed editor providers see unpublished inputs. The action browser,
// linked files, remote validation and execution keep the server catalog.
export function draftCatalog(
  data: HomeData,
  home: string,
  documents: () => readonly TextDocument[],
  lookup: (uri: Uri) => Draft | undefined,
): HomeData {
  return {
    ...data,
    async actions() {
      const saved = await data.actions();
      const services = saved.services;
      if (!mapping(services) || !mapping(services.script)) return saved;
      if (
        !documents().some((doc) => {
          if (doc.isClosed || doc.uri.scheme !== "spook") return false;
          const script = lookup(doc.uri);
          return (
            script?.home === home &&
            script.kind === "script" &&
            !script.isNew &&
            (doc.isDirty ||
              script.snapshot ||
              doc.getText() !== script.original)
          );
        })
      )
        return saved;
      // Without the names of the scripts, what is saved is the best there is.
      const identities = await data.scripts().catch(() => undefined);
      if (!identities) return saved;
      // Resolve duplicates after the asynchronous ownership read.
      const candidates = new Map<
        string,
        { doc: TextDocument; draft: Draft } | undefined
      >();
      for (const doc of documents()) {
        if (doc.isClosed || doc.uri.scheme !== "spook") continue;
        const draft = lookup(doc.uri);
        if (
          !draft ||
          draft.home !== home ||
          draft.kind !== "script" ||
          draft.isNew
        )
          continue;
        const action = "script." + draft.key;
        if (!directScript(action) || !Object.hasOwn(services.script, draft.key))
          continue;
        candidates.set(
          action,
          candidates.has(action) ? undefined : { doc, draft },
        );
      }

      const draftScripts = new Set<string>();
      const removedScriptFields = new Map<string, ReadonlySet<string>>();
      const changes: Record<string, unknown> = {};
      for (const [action, entry] of candidates) {
        if (!entry) continue;
        const { doc, draft } = entry;
        if (draft.accessIssue || identities.entity(action) !== draft.ref.id)
          continue;
        const metadata = services.script[draft.key];
        if (!mapping(metadata)) continue;
        const { fields, removed } = fieldChange(doc, draft.original);
        if (!fields) continue;
        // A remote edit may have changed the script since this draft opened.
        const savedFields = metadata.fields;
        if (removed.length && mapping(savedFields)) {
          const confirmed = removed.filter(
            (id) => Object.hasOwn(savedFields, id) && mapping(savedFields[id]),
          );
          if (confirmed.length)
            removedScriptFields.set(action, new Set(confirmed));
        }
        changes[draft.key] = { ...metadata, fields };
        draftScripts.add(action);
      }
      return draftScripts.size
        ? {
            ...saved,
            draftScripts,
            ...(removedScriptFields.size && { removedScriptFields }),
            services: {
              ...services,
              script: { ...services.script, ...changes },
            },
          }
        : saved;
    },
  };
}
