// VS Code drops a byte order mark and evens out mixed line endings. Compare a
// document with file contents the way the editor would show them.
export const editorText = (text: string) =>
  text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");

// A text from the home for a document that can have Windows line endings.
export const lineEndsLike = (text: string, document: string) =>
  document.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
