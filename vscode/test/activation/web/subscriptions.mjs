import { expect } from "playwright/test";

const streams = ["render_template", "subscribe_condition", "subscribe_trigger"];

function frame(payload) {
  try {
    return JSON.parse(payload);
  } catch {
    throw new Error("Invalid Home Assistant WebSocket frame");
  }
}

// Measure only the extra streams opened after the warm-up editor closes.
// Retain request IDs and types, never template text or event payloads.
export async function checkSubscriptions(page, command, picker, socket) {
  const brightness = page
    .locator(".monaco-editor .view-line:visible")
    .filter({ hasText: "brightness_pct:" })
    .first();
  await brightness.waitFor({ state: "hidden" });
  const pending = new Map();
  const active = new Map();
  function sent({ payload }) {
    const { id, type, subscription } = frame(payload);
    if (streams.includes(type)) pending.set(id, { type });
    if (type === "unsubscribe_events" && active.has(subscription))
      pending.set(id, { subscription });
  }
  function received({ payload }) {
    const { id, type, success } = frame(payload);
    const request = pending.get(id);
    if (!request || type !== "result") return;
    pending.delete(id);
    if (!success) return;
    if (request.type) active.set(id, request.type);
    else active.delete(request.subscription);
  }
  const snapshot = () => ({
    closed: socket.isClosed(),
    pending: pending.size,
    active: [...active.values()].sort(),
  });
  const settled = (expected) =>
    expect
      .poll(snapshot, { timeout: 10000 })
      .toEqual({ closed: false, pending: 0, active: expected });
  socket.on("framesent", sent);
  socket.on("framereceived", received);
  try {
    for (let cycle = 0; cycle < 2; cycle++) {
      await command("Open Automation");
      await picker
        .locator(".monaco-list-row:visible")
        .filter({ hasText: "Hallway lighting" })
        .first()
        .click();
      await brightness.waitFor();
      await settled(streams);
      await command("View: Close Editor", "");
      await brightness.waitFor({ state: "hidden" });
      await settled([]);
    }
    console.log(
      "Home Assistant acknowledged all three live checks and their removal twice",
    );
  } finally {
    socket.off("framesent", sent);
    socket.off("framereceived", received);
  }
}
