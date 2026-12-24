import type { TextDocument } from "vscode";

// Whether a link in a hover is about this document. VS Code decodes what is in
// a link once more than it was encoded, so a space in a path comes back as a
// space.
export function isDocOfLink(link: unknown, doc: TextDocument) {
  const uri = doc.uri.toString();
  return link === uri || link === decodeURIComponent(uri);
}
