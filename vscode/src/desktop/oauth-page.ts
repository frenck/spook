import { randomBytes } from "node:crypto";

import { locale } from "../i18n.ts";
import { escape, htmlText as local } from "../webview-text.ts";

export type CallbackResult = "signedIn" | "denied" | "unknown";

// The waving Spook of design/spook, standing still: this page loads nothing. His
// dark outline keeps him readable on a light page too.
const ghost = `<svg viewBox="16 4 480 480" width="128" height="128" aria-hidden="true">
<ellipse cx="108.4" cy="263" rx="43.2" ry="82.6" fill="#0e8393" stroke="#0e8393" stroke-width="24" stroke-linecap="butt" stroke-linejoin="round" transform="matrix(0.9 -0.43 0.43 0.9 -103 72.66)"></ellipse>
<ellipse cx="400.6" cy="263" rx="43.2" ry="82.6" fill="#0e8393" stroke="#0e8393" stroke-width="24" stroke-linecap="butt" stroke-linejoin="round" transform="matrix(0.92 0.4 -0.4 0.92 153.85 -200.91)"></ellipse>
<path d="M123.6 211.4A130.9 130.9 0 0 1 385.4 211.4V421A32 32 0 0 0 322.05 422H319.35A32 32 0 0 0 255.85 422H253.15A32 32 0 0 0 189.65 422H186.95A32 32 0 0 0 123.6 421Z" fill="#0e8393" stroke="#0e8393" stroke-width="24" stroke-linecap="butt" stroke-linejoin="round"></path>
<ellipse cx="108.4" cy="263" rx="43.2" ry="82.6" fill="#24fefd" transform="matrix(0.9 -0.43 0.43 0.9 -103 72.66)"></ellipse>
<ellipse cx="400.6" cy="263" rx="43.2" ry="82.6" fill="#24fefd" transform="matrix(0.92 0.4 -0.4 0.92 153.85 -200.91)"></ellipse>
<path d="M123.6 211.4A130.9 130.9 0 0 1 385.4 211.4V421A32 32 0 0 0 322.05 422H319.35A32 32 0 0 0 255.85 422H253.15A32 32 0 0 0 189.65 422H186.95A32 32 0 0 0 123.6 421Z" fill="#24fefd"></path>
<circle cx="201.5" cy="174.4" r="14" fill="#17191b" transform="matrix(1.42 0 0 1.42 -105.63 -94.5)"></circle>
<circle cx="301.5" cy="174.4" r="14" fill="#17191b" transform="matrix(1.42 0 0 1.42 -105.63 -94.5)"></circle>
<path d="M213 238H290A38.5 42 0 0 1 213 238Z" fill="#17191b" transform="matrix(1.42 0 0 1.42 -105.63 -94.5)"></path>
<path d="M231.84 274.11A22 22 0 0 1 271.15 274.12A38.5 42 0 0 1 231.84 274.11Z" fill="#ec1b24" transform="matrix(1.42 0 0 1.42 -105.63 -94.5)"></path>
<path d="M452 120Q466 140 458 164" fill="none" stroke="#7c3aed" stroke-width="9" stroke-linecap="round" stroke-linejoin="miter"></path>
<path d="M422 80Q446 84 458 100" fill="none" stroke="#7c3aed" stroke-width="9" stroke-linecap="round" stroke-linejoin="miter"></path>
</svg>`;

function words(result: CallbackResult) {
  switch (result) {
    // VS Code still has to finish the sign-in, so do not say it is connected.
    case "signedIn":
      return {
        title: local("VS Code takes it from here"),
        text: local("Home Assistant let you in. You can close this tab."),
      };
    case "denied":
      return {
        title: local("You are not signed in"),
        text: local(
          "Home Assistant did not finish the sign-in. Go back to VS Code to try again. You can close this tab.",
        ),
      };
    case "unknown":
      return {
        title: local("This page belongs to no sign-in"),
        text: local(
          "Go back to VS Code and start signing in from there. You can close this tab.",
        ),
      };
  }
}

// What the browser shows after signing in. It loads and runs nothing. A browser
// has no theme of VS Code, so it cannot have the style of the other pages. It
// follows them where it can: one column, a title and plain text.
export function callbackPage(result: CallbackResult) {
  const nonce = randomBytes(16).toString("base64");
  const { title, text } = words(result);
  return {
    policy: `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    html: `<!doctype html>
<html lang="${escape(locale)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Spook</title>
<style nonce="${nonce}">
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:18px/1.55 system-ui,sans-serif;color:#17191b;background:#f6f8f9}
main{max-width:30em;padding:32px;text-align:center}
h1{margin:16px 0 8px;font-size:1.7em;line-height:1.2}
p{margin:0}
@media(prefers-color-scheme:dark){body{color:#eef2f3;background:#17191b}}
</style></head>
<body><main>${result === "signedIn" ? ghost : ""}
<h1>${title}</h1>
<p>${text}</p>
</main></body></html>`,
  };
}
