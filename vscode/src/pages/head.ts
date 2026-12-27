import { escape } from "../webview-text.ts";
import { styles } from "./styles.ts";

// The head of a page. Its own style and scripts carry the nonce, and nothing
// else gets in, except for what the page adds to the policy.
export function pageHead({
  nonce,
  title,
  style = "",
  policy = "",
}: {
  nonce: string;
  title?: string;
  style?: string;
  policy?: string;
}) {
  return `<head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
${title === undefined ? "" : `<title>${escape(title)}</title>\n`}<style nonce="${nonce}">${styles}${style}</style></head>`;
}
