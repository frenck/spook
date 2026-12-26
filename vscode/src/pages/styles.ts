// What every page of Spook in VS Code looks like. A page adds only what is
// special to it, like the drawing of X-ray. How titles and buttons look is
// decided here, and test/pages/styles.test.ts holds every page to it.
export const styles = `
:root {
  --accent: var(--vscode-textLink-foreground);
  --muted: var(--vscode-descriptionForeground);
  --line: var(--vscode-contrastBorder, var(--vscode-widget-border, color-mix(in srgb, currentColor 14%, transparent)));
  --tint: color-mix(in srgb, var(--accent) 9%, transparent);
}
* {box-sizing:border-box}
[hidden] {display:none!important}
body {margin:0;padding:0;color:var(--vscode-editor-foreground);background:var(--vscode-editor-background);font:var(--vscode-font-size)/1.5 var(--vscode-font-family)}
main {max-width:760px;margin:auto;padding:clamp(16px,5vw,48px);overflow-wrap:anywhere}
main.wide {max-width:none;padding:clamp(12px,3vw,24px)}
header,nav,.top {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
header {justify-content:space-between}
h1,h2,h3,p,dl,dd {margin:0}
h1,.title {font-size:clamp(1.6em,3.8vw,2.1em);line-height:1.26;letter-spacing:-.02em;font-weight:600}
main.wide h1,main.wide .title {font-size:1.6em}
h2 {font-size:1.2em;font-weight:600}
h3 {font-size:1em;font-weight:600}
p {margin-top:12px}
p,dt,.kicker {color:var(--muted)}
.kicker {font-size:.85em;font-weight:650;letter-spacing:.1em;text-transform:uppercase}
/* A page about one thing starts with its name, and how it is. */
.hero {display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin:26px 0}
.identity {flex:1;min-width:min(100%,180px)}
main>section {padding:22px 0}
main>section+section {border-top:1px solid var(--line)}

button {max-width:100%;padding:6px 12px;border:1px solid var(--vscode-button-border,var(--vscode-contrastBorder,transparent));border-radius:5px;font:inherit;font-weight:500;overflow-wrap:anywhere;cursor:pointer;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
button:hover {background:var(--vscode-button-secondaryHoverBackground)}
button.primary {color:var(--vscode-button-foreground);background:var(--vscode-button-background)}
button.primary:hover {background:var(--vscode-button-hoverBackground)}
button.small {padding:3px 10px}
button:has(>svg) {display:inline-flex;align-items:center;gap:7px;text-align:start}
button>svg {flex:none}
button.link {padding:3px;border-color:transparent;text-align:start;color:var(--accent);background:none}
button.link:hover {text-decoration:underline}
button.within {display:inline;padding:0;border:0;font-weight:600;text-decoration:underline}
button:is(:disabled,[aria-disabled=true]) {cursor:default;color:var(--vscode-disabledForeground);border-style:dashed}
button.primary:is(:disabled,[aria-disabled=true]) {color:var(--vscode-button-foreground);opacity:.6}
button.within[aria-disabled=true] {text-decoration:none}
button.row {display:flex;align-items:center;gap:14px;width:100%;margin-top:8px;padding:12px 16px;text-align:start;color:inherit;background:var(--tint)}
button.row:hover {background:var(--vscode-list-hoverBackground)}
button.row>span {flex:1;min-width:45%}
button.row small {display:block;color:var(--muted);font-weight:400}
button.pick {color:var(--muted);background:none}
button.pick[aria-pressed=true] {color:var(--accent);background:var(--tint);box-shadow:inset 0 -2px var(--accent)}
.tabs {gap:8px;border-bottom:1px solid var(--line)}
button.tab {color:var(--muted);background:none;border-radius:0;padding:12px 10px;border-color:var(--vscode-contrastBorder,transparent);border-bottom:2px solid var(--vscode-contrastBorder,transparent)}
button.tab:is([aria-selected=true],[aria-pressed=true]) {border-bottom:4px solid var(--accent);padding-bottom:10px;color:var(--vscode-editor-foreground)}

input:not([type=checkbox],[type=radio],[type=range]),select,textarea {min-width:0;max-width:100%;padding:6px 9px;font:inherit;border-radius:4px;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,var(--vscode-contrastBorder,var(--muted)))}
select {text-overflow:ellipsis;color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border-color:var(--vscode-dropdown-border,var(--vscode-contrastBorder,var(--muted)))}
::placeholder {color:var(--vscode-input-placeholderForeground)}
:focus-visible {outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
[tabindex="-1"]:focus:not(:focus-visible) {outline:none}

.state {display:flex;align-items:center;gap:9px;font-weight:600;font-variant-numeric:tabular-nums}
.state::before {content:"";width:9px;height:9px;border-radius:50%;background:var(--vscode-testing-iconPassed,var(--accent));box-shadow:0 0 0 4px color-mix(in srgb,var(--vscode-testing-iconPassed,var(--accent)) 14%,transparent)}
.state.failed::before {background:var(--vscode-errorForeground);box-shadow:none}
.warning-note:not(:empty) {padding:.7em 1em;border:1px solid var(--vscode-inputValidation-warningBorder,var(--vscode-contrastBorder,currentColor));color:var(--vscode-inputValidation-warningForeground,var(--vscode-editor-foreground));background:var(--vscode-inputValidation-warningBackground,transparent)}
.aside {margin-top:12px;padding-left:12px;border-left:3px solid var(--accent)}

code,pre {font:var(--vscode-editor-font-size) var(--vscode-editor-font-family);padding:.14em .35em;border-radius:4px;background:var(--vscode-textCodeBlock-background)}
pre {margin:16px 0;padding:14px;line-height:1.55;white-space:pre-wrap;border:1px solid var(--vscode-contrastBorder,transparent)}
dl {margin-top:10px;font-variant-numeric:tabular-nums}
dl div {display:grid;grid-template-columns:minmax(100px,30%) 1fr;gap:12px;padding:6px 0}
details {margin-top:12px;border-top:1px solid var(--line)}
summary {cursor:pointer;font-weight:600;padding:12px 0 2px}
summary::marker {color:var(--muted)}
@media(max-width:440px) {dl div {grid-template-columns:1fr;gap:2px}}

/* Spook keeps the room he needs beside the text, so nothing moves when he
   comes or goes. A quick answer is there before he is. */
.top {flex-wrap:nowrap;gap:16px}
.top>:first-child {flex:1;min-width:0}
.nothing {display:flex;align-items:center;gap:16px}
.nothing>p {margin:0}
.ghost {flex:none;width:64px;height:64px}
.ghost:empty {display:none}
.ghost>div {animation:ghost-comes .2s .4s both}
.ghost img {display:block;width:100%;height:100%}
.ghost .light,.ghost .still {display:none}
body:is(.vscode-light,.vscode-high-contrast-light) .ghost .light {display:block}
body:is(.vscode-light,.vscode-high-contrast-light) .ghost .dark {display:none}
.vscode-reduce-motion .ghost .moving {display:none}
.vscode-reduce-motion .ghost .still {display:block}
@media(prefers-reduced-motion:reduce) {.ghost .moving {display:none}.ghost .still {display:block}}
@keyframes ghost-comes {from {opacity:0}}
`;
