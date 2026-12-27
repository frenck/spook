import { escape } from "../../webview-text.ts";

// What the pages about one repair or log entry share.

const icons = {
  repair: "M6 4a6 6 0 0 0 7 8l7 7-2 2-7-7A6 6 0 0 1 4 6l4 4 2-2z",
  submit: "M4 12l5 5L20 6",
  cancel: "M6 6l12 12M18 6L6 18",
  document: "M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6 M9 16h6",
  yaml: "M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18",
  copilot:
    "M10 4c0 6-2 9-8 9 6 0 8 3 8 9 0-6 2-9 8-9-6 0-8-3-8-9z M19 2v6 M16 5h6",
  home: "M3 9h18 M3 5h18v15H3z M6 7h.1 M9 7h.1",
  learn: "M14 3h7v7 M21 3L10 14 M10 5H4v15h15v-6",
  search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z M15.5 15.5L21 21",
  report: "M4 20h4L20 8l-4-4L4 16z M13 7l4 4",
  send: "M14 3h7v7 M21 3L10 14 M10 5H4v15h15v-6",
  clipboard: "M9 9h11v12H9z M5 15H4V3h11v2",
  back: "M10 5l-7 7 7 7 M3 12h18",
};

export type Action = keyof typeof icons;

type Look = { main?: boolean; title?: string };

export function button(name: Action, label: string, look: Look = {}) {
  const main = look.main ? ' class="primary"' : "";
  const title = look.title ? ` title="${escape(look.title)}"` : "";
  return `<button data-action="${name}"${main}${title}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>${label}</button>`;
}

// The whole page is new. Put the focus where the person goes on.
export function goOnScript(selector: string) {
  return `const goOn=()=>document.querySelector("${selector}")?.focus();
// Never take the focus from another editor. It may come back later.
if(document.hasFocus())goOn();
else addEventListener("focus",goOn,{once:true});`;
}
