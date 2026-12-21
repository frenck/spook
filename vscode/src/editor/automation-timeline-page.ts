import { locale, t } from "../i18n.ts";
import { escape, htmlText, scriptValue } from "../webview-text.ts";
import {
  projectScenario,
  maxScenarioSeconds,
  type ScenarioEvent,
  type ScenarioModel,
} from "./copilot-behavior.ts";

export function timelineView(
  model: ScenarioModel,
  event: ScenarioEvent,
  at?: number,
) {
  const restart = event !== "retrigger";
  const start = restart ? model.hold : 0;
  const end = start + model.durationSeconds;
  const max = Math.min(maxScenarioSeconds, Math.max(1, Math.ceil(end * 1.1)));
  const result = projectScenario(model, event, at);
  const elapsed = result.elapsedSeconds;
  const timing = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "second",
    maximumFractionDigits: 3,
  });
  const time = (seconds: number) => timing.format(seconds);
  const eventLabel =
    event === "restart"
      ? t("Restart Home Assistant")
      : event === "reload"
        ? t("Reload")
        : t("Second trigger");
  const steps = [{ at: 0, label: restart ? t("Event") : t("Trigger") }];
  if (start > 0) steps.push({ at: start, label: t("Trigger") });
  let cursor = start;
  const delays = new Map(model.delays.map((delay) => [delay.step, delay]));
  for (let i = 1; i < (model.stoppedAt ?? model.actionCount + 1); i++) {
    const delay = delays.get(i);
    const detail = delay
      ? t("Delay") + " · " + time(delay.until - delay.from)
      : t("Action");
    steps.push({ at: cursor, label: t("Step {0}", i) + " · " + detail });
    if (delay) cursor = start + delay.until;
  }
  steps.push({
    at: end,
    label: model.stoppedAt
      ? t("Step {0}", model.stoppedAt) + " · " + t("Unknown outcome")
      : t("Finished"),
  });
  const { outcomeCode } = result;
  const interrupt =
    outcomeCode === "cancelHold" ||
    outcomeCode === "interrupt" ||
    outcomeCode === "restart";
  const outcome = {
    unsupported: t("The projection stops at an unsupported action."),
    cancelHold: t("The pending trigger is cancelled."),
    finished: t("The run has already finished."),
    newRun: t("A new run can start."),
    interrupt: t("The run stops. Later actions do not resume."),
    restart: t("The old run stops and a new one starts."),
    single: t("The second trigger is ignored."),
    queued: t(
      "The next run waits for the first to finish if capacity permits.",
    ),
    parallel: t("Both runs overlap if capacity permits."),
  }[outcomeCode];
  const second =
    result.phase === "delay" ? result.secondRunIfAdmitted : undefined;
  const rows = steps.map((s) => ({
    at: s.at,
    label: s.label,
    kind: interrupt && s.at > elapsed ? "cancelled" : "baseline",
  }));
  rows.push({ at: elapsed, label: eventLabel, kind: "event" });
  if (second)
    rows.push({
      at: second.startSeconds,
      label:
        t("Run {0}", 2) +
        " · " +
        time(second.startSeconds) +
        " – " +
        time(second.finishSeconds),
      kind: "second",
    });
  return {
    max,
    elapsed,
    event,
    time: time(elapsed),
    outcome,
    origin: restart
      ? t("Seconds since the qualifying event")
      : t("Seconds since the first trigger fired"),
    rows: rows
      .sort((a, b) => a.at - b.at)
      .map(({ at, kind, label }) => ({
        time: time(at),
        kind,
        label: kind === "cancelled" ? label + " · " + t("Cancelled") : label,
      })),
  };
}

export function timelinePage(model: ScenarioModel) {
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="${escape(locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">
body{color:var(--vscode-editor-foreground);background:var(--vscode-editor-background);margin:0;padding:0}
main{max-width:680px;margin:auto;padding:clamp(16px,5vw,48px);overflow-wrap:anywhere;line-height:1.55}
h1{font-size:1.65em;margin:0 0 .4em}
header,p,.time{color:var(--vscode-descriptionForeground)}
code{background:var(--vscode-textCodeBlock-background);padding:3px 6px;border-radius:4px}
fieldset{margin:1.5em 0;border:none;padding:0;min-width:0}
label{display:block;font-weight:600}
select{display:block;width:100%;margin:.35em 0 1.2em;padding:8px;font:inherit;color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border:1px solid var(--vscode-dropdown-border,transparent);border-radius:4px}
:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
output{font-variant-numeric:tabular-nums;font-weight:600}
input{display:block;cursor:pointer;width:100%;margin:1em 0;accent-color:var(--vscode-focusBorder)}
aside{padding:1em;border-left:3px solid var(--vscode-focusBorder);background:var(--vscode-textBlockQuote-background)}
ol{padding:0;list-style:none;margin:1.5em 0}
li{display:grid;grid-template-columns:minmax(5em,22%) 1fr;gap:14px}
.time{font-variant-numeric:tabular-nums;text-align:right;padding:.7em 0}
.step{position:relative;padding:.7em 0 .7em 18px;border-left:2px solid var(--vscode-panel-border,currentColor)}
.step:before{content:"";position:absolute;top:1.12em;left:-6px;background:currentColor;border-radius:50%;width:10px;height:10px}
.event,.event .time,.second{font-weight:bold;color:var(--vscode-textLink-foreground)}
.event .step:before{border-radius:0;transform:rotate(45deg)}
.cancelled .step{text-decoration:line-through;color:var(--vscode-descriptionForeground)}
@media(forced-colors:active){.step:before{border:1px solid CanvasText}}
</style></head>
<body><main>
<h1>${htmlText("Automation timeline")}</h1>
<header>${htmlText("Run mode")} · <code>${escape(model.policy)}</code> · ${htmlText("Actions")} · ${model.actionCount}</header>
<p>${htmlText("Local simulation. Conditions pass and service calls finish instantly. No actions run.")}</p>
<fieldset>
<label for="event">${htmlText("Event")}</label>
<select id="event">
<option value="restart">${htmlText("Restart Home Assistant")}</option>
<option value="reload">${htmlText("Reload")}</option>
<option value="retrigger">${htmlText("Second trigger")}</option>
</select>
<label for="elapsed" id="origin"></label>
<input id="elapsed" type="range" min="0" step="any">
<output for="elapsed"></output>
</fieldset>
<aside role="status"></aside>
<ol aria-label="${htmlText("Automation timeline")}"></ol>
</main><script nonce="${nonce}">
const api=acquireVsCodeApi(),eventInput=document.querySelector("select"),elapsed=document.querySelector("input"),list=document.querySelector("ol");
let pending;
function render(data){
 if(eventInput.value!==data.event || (pending!==undefined && pending!==data.elapsed))return;
 pending=undefined;
 elapsed.disabled=false;
 document.querySelector("#origin").textContent=data.origin;
 elapsed.max=data.max;elapsed.value=data.elapsed;
 elapsed.setAttribute("aria-valuetext",data.time);
 document.querySelector("output").textContent=data.time;
 document.querySelector("aside").textContent=data.outcome;
 list.replaceChildren(...data.rows.map(row=>{
   const item=document.createElement("li"),time=document.createElement("span"),step=document.createElement("span");
   item.className=row.kind;time.className="time";step.className="step";
   time.textContent=row.time;step.textContent=row.label;
   item.append(time,step);return item;
 }));
}
eventInput.onchange=()=>{pending=undefined;elapsed.disabled=true;api.postMessage({event:eventInput.value})};
elapsed.oninput=()=>{pending=elapsed.valueAsNumber;api.postMessage({event:eventInput.value,at:pending})};
window.addEventListener("message",e=>render(e.data));
render(${scriptValue(timelineView(model, "restart"))});
</script></body></html>`;
}
