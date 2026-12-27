// What only the icon browser has: a grid of drawings between a search and the
// icon that is selected. In the side bar there is not much room for all of it.
// The search and the sets stand below each other when their words do not fit.
export const iconStyles = `
body {background:none}
#app {display:grid;height:100vh;max-width:1280px;padding:0;grid-template-rows:auto minmax(68px,1fr) auto;color:var(--vscode-sideBar-foreground)}
#app.expanded {color:var(--vscode-editor-foreground)}
header,footer {display:grid;gap:8px;align-items:center;padding:10px 12px}
header {grid-template-columns:repeat(auto-fit,minmax(min(100%,12em),1fr))}
h1,[role=status] {grid-column:1/-1}
[role=status] {font-size:.92em;color:var(--muted)}
#app>section {overflow:auto;padding:2px 10px 10px;scrollbar-gutter:stable}
section button {width:100%;margin-top:8px}
[role=listbox] {display:grid;grid-template-columns:repeat(auto-fill,minmax(42px,1fr));gap:4px}
[role=option] {display:grid;place-items:center;height:46px;min-width:0;border:1px solid transparent;border-radius:5px;scroll-margin:4px;cursor:pointer}
[role=option]:hover {background:var(--vscode-list-hoverBackground);border-color:var(--vscode-contrastActiveBorder,transparent)}
[role=option][aria-selected=true] {background:var(--vscode-list-inactiveSelectionBackground);border:2px solid var(--vscode-focusBorder)}
[role=option] img {width:26px;height:26px}
span {display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.85em}
footer {border-top:1px solid var(--line);grid-template-columns:58px minmax(0,1fr)}
footer>div:first-child {grid-row:1/3;display:grid;place-items:center;min-width:0}
footer img {width:54px;height:54px}
footer code {justify-self:start;max-width:100%;max-height:3.9em;overflow:auto;user-select:text}
footer>div:last-child {display:flex;gap:6px;flex-wrap:wrap}
footer button {flex:1 0 auto}
@media(max-width:235px) {
  footer>div:first-child {grid-row:1}
  footer>div:last-child {grid-column:1/-1}
}
@media(max-height:300px) {
  header,footer {padding:5px 8px;gap:4px}
  footer {grid-template-columns:38px minmax(0,1fr)}
  footer img {width:36px;height:36px}
}
.expanded [role=listbox] {grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:8px}
.expanded [role=option] {height:82px;align-content:center;gap:7px;padding:5px}
.expanded [role=option] img {width:34px;height:34px}
@media(min-width:560px) {
  .expanded header,.expanded footer {padding:18px 24px;gap:12px}
  private app.expanded>section {padding-inline:24px 12px}
  .expanded header {grid-template-columns:minmax(0,1fr) min(30%,220px)}
  .expanded footer {grid-template-columns:58px minmax(0,1fr) auto}
  .expanded footer>div:first-child {grid-row:1}
}
`;
