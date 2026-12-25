import type { Uri, Webview } from "vscode";

import { escape } from "../webview-text.ts";

// How Spook feels, by what a page has to say. There is no face for what went
// wrong: next to a problem, a failed save or a lost connection he stays away.
export type Mood =
  // Something got done.
  | "celebrating"
  // Hello.
  | "happy"
  // The home was asked, and there is no answer yet.
  | "looking"
  // It answered, and nobody knows.
  | "puzzled"
  // There is nothing here, and that is fine.
  | "asleep";

type Host = Pick<Webview, "asWebviewUri">;

let media: Uri | undefined;

export function initializeGhosts(folder: Uri) {
  media = folder;
}

// What a page with a ghost can load.
export function ghostFolder() {
  return media ? [media] : [];
}

// The files come from a host with a plus sign in its name, which no policy can
// spell. So the host can be any of VS Code, and the file only this one.
function imageSource(url: string) {
  return url.replace(
    /^https:\/\/[^/]+\.vscode-cdn\.net\//,
    () => "https://*.vscode-cdn.net/",
  );
}

// The ghost of a page with every mood it can have, and what its policy has to
// let in for that: those files and nothing else. The words say it all without
// him, so a screen reader skips him.
export function drawGhost(
  webview: Host | undefined,
  moods: Mood[],
  mood?: Mood,
) {
  const sources: string[] = [];
  function image(name: string, className: string) {
    if (!webview || !media) return "";
    const file = media.with({ path: media.path + "/" + name });
    const url = webview.asWebviewUri(file).toString();
    sources.push(imageSource(url));
    return `<img class="${className}" alt="" loading="lazy" src="${escape(url)}">`;
  }

  const faces = media && webview ? moods : [];
  const html = `<div class="ghost" id="ghost" aria-hidden="true">${faces
    .map(
      (face) =>
        `<div data-mood="${face}"${face === mood ? "" : " hidden"}>${[
          "dark",
          "light",
        ]
          .map(
            (theme) =>
              `<div class="${theme}">${image(`${face}-${theme}.gif`, "moving")}${image(`${face}-${theme}.svg`, "still")}</div>`,
          )
          .join("")}</div>`,
    )
    .join("")}</div>`;
  const files = escape(sources.join(" "));
  return { html, files, policy: files && ` img-src ${files};` };
}

// For in a page: shows the face of this mood, or none.
export const ghostScript = `
function feel(mood){
  for(const face of document.getElementById("ghost").children)face.hidden=face.dataset.mood!==mood;
}
`;
