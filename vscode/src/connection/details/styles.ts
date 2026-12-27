// What only Connection Details has: the home it is about, and its numbers.
export const connectionStyles = `
.mark {display:block;width:60px;height:auto;flex:none}
.identity span,section span {color:var(--muted)}
.overview {display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:26px 0}
.overview section {border:1px solid var(--line);border-radius:10px;padding:18px 22px;min-width:0}
.overview h3 {margin-top:16px}
.overview dl div {grid-template-columns:1fr auto;padding:3px 0}
.metrics {display:grid;grid-template-columns:repeat(4,1fr);margin:18px 0;background:var(--tint);border-radius:9px;padding:16px 0;row-gap:14px}
.metrics div {padding:0 18px;color:var(--muted)}
.metrics div+div {border-left:1px solid var(--line)}
.metrics strong {display:block;color:var(--vscode-editor-foreground);font-size:1.85em;font-weight:600;line-height:1.25;font-variant-numeric:tabular-nums}
@media(max-width:620px) {
  .overview {grid-template-columns:1fr}
  .metrics {grid-template-columns:repeat(2,1fr)}
  .metrics div:nth-child(3) {border:0}
  .mark {width:46px}
}
`;
