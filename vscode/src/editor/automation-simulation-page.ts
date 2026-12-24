import { locale, t } from "../i18n.ts";
import { styles } from "../pages/styles.ts";
import { escape, htmlText } from "../webview-text.ts";
import {
  projectScenario,
  maxScenarioSeconds,
  type ScenarioEvent,
  type ScenarioModel,
} from "./copilot-behavior.ts";

export function simulationView(
  model: ScenarioModel,
  event: ScenarioEvent,
  at?: number,
) {
  const restart = event !== "retrigger";
  const start = restart ? model.hold : 0;
  const end = start + model.durationSeconds;
  const max = Math.min(maxScenarioSeconds, Math.max(1, Math.ceil(end * 1.1)));
  const result = projectScenario(
    model,
    event,
    at === undefined ? undefined : Math.min(at, max),
  );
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
    policy: model.policy,
    actions: new Intl.NumberFormat(locale).format(model.actionCount),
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

export function simulationPage() {
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="${escape(locale)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">${styles}
fieldset{margin:1.5em 0;border:none;padding:0;min-width:0}
label{display:block;font-weight:600}
select{display:block;width:100%;margin:.35em 0 1.2em}
output{font-variant-numeric:tabular-nums;font-weight:600}
input{display:block;cursor:pointer;width:100%;margin:1em 0;accent-color:var(--vscode-focusBorder)}
ol{padding:0;list-style:none;margin:1.5em 0}
li{display:grid;grid-template-columns:minmax(5em,22%) 1fr;gap:14px}
.time{color:var(--muted);font-variant-numeric:tabular-nums;text-align:right;padding:.7em 0}
.step{position:relative;padding:.7em 0 .7em 18px;border-left:2px solid var(--line)}
.step:before{content:"";position:absolute;top:1.12em;left:-6px;background:currentColor;border-radius:50%;width:10px;height:10px}
.event,.event .time,.second{font-weight:bold;color:var(--accent)}
.event .step:before{border-radius:0;transform:rotate(45deg)}
.cancelled .step{text-decoration:line-through;color:var(--muted)}
@media(forced-colors:active){.step:before{border:1px solid CanvasText}}
</style></head>
<body><main>
<h1>${htmlText("Automation simulation")}</h1>
<p>${htmlText("Run mode")} · <code></code> · ${htmlText("Actions")} · <span id="actions"></span></p>
<p id="note" class="warning-note" role="status"></p>
<p>${htmlText("Local simulation. Conditions pass and service calls finish instantly. No actions run.")}</p>
<fieldset disabled>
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
<aside class="aside" role="status"></aside>
<ol aria-label="${htmlText("Automation simulation")}"></ol>
</main><script nonce="${nonce}">
const api=acquireVsCodeApi(),eventInput=document.querySelector("select"),elapsed=document.querySelector("input"),list=document.querySelector("ol");
let pending,started=false;
// Writing the same text again would make a screen reader repeat it.
function say(query,text){
 const node=document.querySelector(query);
 if(node.textContent!==text)node.textContent=text;
}
function render(data){
 say("#note",data.note);
 // A hidden page starts over. The extension still knows what was chosen.
 if(!started)eventInput.value=data.event;
 if(eventInput.value!==data.event || (pending!==undefined && pending!==data.asked))return;
 pending=undefined;
 document.querySelector("fieldset").disabled=false;
 elapsed.disabled=false;
 say("code",data.policy);
 say("#actions",data.actions);
 say("#origin",data.origin);
 elapsed.max=data.max;elapsed.value=data.elapsed;
 elapsed.setAttribute("aria-valuetext",data.time);
 say("output",data.time);
 say("aside",data.outcome);
 list.replaceChildren(...data.rows.map(row=>{
   const item=document.createElement("li"),time=document.createElement("span"),step=document.createElement("span");
   item.className=row.kind;time.className="time";step.className="step";
   time.textContent=row.time;step.textContent=row.label;
   item.append(time,step);return item;
 }));
 if(!started)scrollTo(0,api.getState()?.scroll??0);
 started=true;
}
eventInput.onchange=()=>{pending=undefined;elapsed.disabled=true;api.postMessage({event:eventInput.value})};
elapsed.oninput=()=>{pending=elapsed.valueAsNumber;api.postMessage({event:eventInput.value,at:pending})};
window.addEventListener("scroll",()=>{if(started)api.setState({scroll:scrollY})});
window.addEventListener("message",e=>render(e.data));
api.postMessage("ready");
</script></body></html>`;
}
