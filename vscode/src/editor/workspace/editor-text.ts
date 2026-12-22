// VS Code drops a byte order mark and evens out mixed line endings. Compare a
// document with file contents the way the editor would show them.
export const editorText = (text: string) =>
  text.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
