import type { TextDocument } from "vscode";

// VS Code decodes what is in a link once more than it was encoded, so a space
// in a path comes back as a space.
function isDocOfLink(link: unknown, doc: TextDocument) {
  const uri = doc.uri.toString();
  return link === uri || link === decodeURIComponent(uri);
}

// The document that a link in a hover is about. One name can be the encoded
// form of another, and then there is no telling which of the two it was.
export function docOfLink(link: unknown, docs: readonly TextDocument[]) {
  const found = new Set(docs.filter((doc) => isDocOfLink(link, doc)));
  return found.size === 1 ? [...found][0] : undefined;
}
