import assert from "node:assert/strict";
import test from "node:test";
import {
  automationScenario,
  scenarioModel,
} from "../../src/editor/copilot-behavior.ts";
import {
  timelinePage,
  timelineView,
} from "../../src/editor/automation-timeline-page.ts";

const yaml = `alias: 'Private </script><script>alert(1)</script>'
mode: queued
triggers:
  - trigger: state
    entity_id: binary_sensor.private
    for: "00:02:00"
actions:
  - action: light.turn_on
  - delay: 30
  - action: light.turn_off
`;
function compile(text = yaml) {
  const model = scenarioModel(text, 0, "automation");
  assert.equal(model.status, "ok");
  return model;
}
test("a restart during the hold or later delay marks only subsequent steps as cancelled", () => {
  const model = compile();
  const pending = timelineView(model, "restart");
  assert.equal(pending.elapsed, 60);
  assert.match(pending.outcome, /cancelled/);
  const later = timelineView(model, "reload", 132);
  assert.equal(later.rows.filter((x) => x.kind === "cancelled").length, 2);
  assert.match(
    later.rows.find((x) => x.label.includes("Step 3"))!.label,
    /Cancelled/,
  );
  assert.equal(
    later.rows.find((x) => x.label.includes("Step 1"))?.kind,
    "baseline",
  );
  assert.equal(
    timelineView(model, "restart", 151).outcome,
    "The run has already finished.",
  );
});
test("the second trigger uses firing time and shows a conditional queued run", () => {
  const view = timelineView(compile(), "retrigger", 15);
  assert.equal(view.rows.find((x) => x.kind === "second")?.time, "30 sec");
  assert.equal(view.rows.filter((x) => x.kind === "cancelled").length, 0);
  assert.match(view.outcome, /capacity/);
  const single = timelineView(
    compile(yaml.replace("queued", "single")),
    "retrigger",
    15,
  );
  assert.match(single.outcome, /ignored/);
  assert.equal(
    single.rows.some((x) => x.kind === "second"),
    false,
  );
});
test("opaque steps stop the projection and long durations stay in slider range", () => {
  const stopped = timelineView(
    compile(yaml.replace("delay: 30", "choose: []")),
    "retrigger",
    5,
  );
  assert.match(stopped.outcome, /unsupported/);
  assert.equal(
    stopped.rows.some((x) => x.label.includes("Step 3")),
    false,
  );
  const long = timelineView(
    compile(yaml.replace("delay: 30", "delay: 2000000")),
    "retrigger",
  );
  assert.equal(long.elapsed, long.max);
  assert.equal(long.max, 604800);
});
test("the model and webview omit user data and do not load external content", () => {
  const model = compile();
  const html = timelinePage(model);
  assert.doesNotMatch(
    JSON.stringify(model) + html,
    /private|turn_on|alert\(1\)|binary_sensor/i,
  );
  assert.match(html, /default-src 'none'/);
  assert.match(html, /role="status"/);
  assert.match(html, /type="range"/);
});

test("the tool and slider use the same seven-day limit for default event times", () => {
  const long = yaml
    .replace('"00:02:00"', "{days: 16}")
    .replace("delay: 30", "delay: 2000000");
  for (const event of ["restart", "reload", "retrigger"] as const) {
    const tool = automationScenario(long, 0, { event }, "automation");
    assert.equal(tool.status, "ok");
    const view = timelineView(compile(long), event);
    assert.equal(tool.elapsedSeconds, 604800);
    assert.equal(view.elapsed, tool.elapsedSeconds);
    assert.equal(
      tool.outcomeCode,
      event === "retrigger" ? "queued" : "cancelHold",
    );
    assert.match(
      view.outcome,
      event === "retrigger" ? /capacity/ : /cancelled/,
    );
  }
});
