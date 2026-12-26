// VS Code drops a byte order mark and evens out mixed line endings. Compare a
// document with file contents the way the editor would show them.
export const editorText = (text: string) =>
  text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");

// A text with the line endings of the document it goes into.
export const lineEndsLike = (text: string, document: string) =>
  text.replace(/\r?\n/g, document.includes("\r\n") ? "\r\n" : "\n");
