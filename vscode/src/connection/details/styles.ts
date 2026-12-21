export const styles = `
:root {
  --accent: var(--vscode-textLink-foreground);
  --muted: var(--vscode-descriptionForeground);
  --line: var(--vscode-contrastBorder, color-mix(in srgb, currentColor 14%, transparent));
  --tint: color-mix(in srgb, var(--accent) 9%, transparent);
}
* {box-sizing:border-box}
body {margin:0; padding:0; color:var(--vscode-editor-foreground);background:var(--vscode-editor-background);font:var(--vscode-font-size)/1.5 var(--vscode-font-family)}
main {max-width:920px;margin:auto;padding:clamp(16px,5vw,52px);overflow-wrap:anywhere}
header,nav,.hero {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
header {justify-content:space-between}
.kicker {font-size:11px;font-weight:650;letter-spacing:.13em;text-transform:uppercase;color:var(--muted)}
.hero {margin:26px 0;gap:16px}
.mark {display:block;width:60px;height:auto;flex:none}
.identity {flex:1;min-width:min(100%,180px)}
.identity span,section span,p,dt {color:var(--muted)}
h1,h2,h3,p,dl {margin:0}
h1 {font-size:clamp(26px,4vw,36px);line-height:1.2;letter-spacing:-.03em;margin-bottom:4px}
h2 {font-size:1.25em;font-weight:600}
h3 {font-size:1.4em;font-weight:550;margin-top:16px}
p {margin-top:14px}
.state {display:flex;align-items:center;gap:9px;font-weight:600;font-variant-numeric:tabular-nums}
.state::before {content:"";width:9px;height:9px;border-radius:50%;background:var(--vscode-testing-iconPassed,var(--accent));box-shadow:0 0 0 4px color-mix(in srgb,var(--vscode-testing-iconPassed,var(--accent)) 14%,transparent)}
.failed::before {background:var(--vscode-errorForeground);box-shadow:none}
button {border:1px solid var(--vscode-button-border,transparent);border-radius:5px;font:inherit;font-weight:500;cursor:pointer;padding:6px 12px;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
button:hover {background:var(--vscode-button-secondaryHoverBackground)}
button.primary {background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
button.primary:hover {background:var(--vscode-button-hoverBackground)}
:focus-visible {outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
.overview {display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:26px 0}
.overview section {border:1px solid var(--line);border-radius:10px;padding:18px 22px;min-width:0}
main>section {padding:22px 0}
main>section+section {border-top:1px solid var(--line)}
.metrics {display:grid;grid-template-columns:repeat(4,1fr);margin:18px 0;background:var(--tint);border-radius:9px;padding:16px 0;row-gap:14px}
.metrics div {padding:0 18px;color:var(--muted)}
.metrics div+div {border-left:1px solid var(--line)}
strong {display:block;color:var(--vscode-editor-foreground);font-size:1.85em;font-weight:600;line-height:1.25}
dl,strong {font-variant-numeric:tabular-nums}
dl {margin-top:10px}
dl div {display:grid;grid-template-columns: minmax(100px,28%) 1fr;gap:12px;padding:7px 0}
.overview dl div {grid-template-columns:1fr auto;padding:3px 0}
dd {margin:0}
details {margin-top:12px;border-top:1px solid var(--line)}
summary {cursor:pointer;font-weight:600;padding:12px 0 2px}
summary::marker {color:var(--muted)}
@media(max-width:620px){
  .overview {grid-template-columns:1fr}
  .metrics {grid-template-columns:repeat(2,1fr)}
  .metrics div:nth-child(3){border:0}
  .mark {width:46px}
  .state {margin-left:5px}
  dl div {grid-template-columns:1fr;gap:2px}
}
`;
