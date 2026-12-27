import { t } from "./i18n.ts";

// Use htmlText in HTML and quoted attributes, scriptValue in inline scripts.
export function htmlText(message: string, ...args: (string | number)[]) {
  return escape(t(message, ...args));
}

export function escape(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function scriptValue(value: unknown) {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}
