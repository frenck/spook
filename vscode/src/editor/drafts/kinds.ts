import { mapping } from "../../protocol/values.ts";
import type { DocumentKind, DocumentRef } from "./draft.ts";

// What each kind is called, in the order the pickers have them. The code that
// shows one of these translates it.
export const kindNames = {
  automation: "Automation",
  script: "Script",
  dashboard: "Dashboard",
  scene: "Scene",
};
export const newKindNames = {
  automation: "New automation",
  script: "New script",
  dashboard: "New dashboard",
  scene: "New scene",
};
export const kindCodicons = {
  automation: "zap",
  script: "file-code",
  dashboard: "dashboard",
  scene: "symbol-color",
};

// Where the YAML has the name of the item.
export function nameField(kind: DocumentKind) {
  if (kind === "dashboard") return "title";
  return kind === "scene" ? "name" : "alias";
}

const idPatterns: Record<DocumentKind, RegExp> = {
  automation: /^automation\.[a-z0-9_]+$/,
  script: /^script\.[a-z0-9_]+$/,
  dashboard: /^[a-z0-9_-]+$/,
  scene: /^scene\.[a-z0-9_]+$/,
};

export function isKind(kind: unknown): kind is DocumentKind {
  return typeof kind === "string" && Object.hasOwn(idPatterns, kind);
}

// Only the kind and the ID, whatever else the value has.
export function documentReference(value: unknown): DocumentRef | undefined {
  if (!mapping(value)) return;
  const { kind, id } = value;
  if (!isKind(kind) || typeof id !== "string" || !idPatterns[kind].test(id))
    return;
  return { kind, id };
}

export function sameReference(left: DocumentRef, right: DocumentRef) {
  return left.kind === right.kind && left.id === right.id;
}
