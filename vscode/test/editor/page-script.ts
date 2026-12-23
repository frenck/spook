// The script inside a page of Spook, for a test to run.
export function pageScript(html: string) {
  const start = html.indexOf(">", html.indexOf("<script")) + 1;

  return html.slice(start, html.indexOf("</script>", start));
}
