import { testHome } from "./home.mjs";
import { workbench } from "./workbench.mjs";
import { setTimeout as delay } from "node:timers/promises";

await workbench(testHome, async ({ home, page, command, status }) => {
  await command("Connect to Home Assistant");
  await page.getByPlaceholder("https://home.example.com").fill(home.url);
  await page.keyboard.press("Enter");
  await status("Test Home");
  const browser = page.context().browser();
  const cdp = await browser.newBrowserCDPSession();
  const { targetInfos } = await cdp.send("Target.getTargets");
  // The isolated workbench has one worker. Confirm it owns the connection.
  const workers = targetInfos.filter((t) => t.type === "worker");
  if (workers.length !== 1) throw Error("Cannot identify extension worker");
  const { sessionId } = await cdp.send("Target.attachToTarget", {
    targetId: workers[0].targetId,
  });
  let id = 0;
  async function send(method, params = {}) {
    const message = JSON.stringify({ method, params, id: ++id });
    const reply = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cdp.off("Target.receivedMessageFromTarget", receive);
        reject(Error("Worker timeout " + method));
      }, 10000);
      function receive(event) {
        if (event.sessionId !== sessionId) return;
        const response = JSON.parse(event.message);
        if (response.id !== id) return;
        clearTimeout(timer);
        cdp.off("Target.receivedMessageFromTarget", receive);
        if (response.error) reject(Error(response.error.message));
        else resolve(response.result);
      }
      cdp.on("Target.receivedMessageFromTarget", receive);
    });
    await cdp.send("Target.sendMessageToTarget", { sessionId, message });
    return reply;
  }
  async function sample(label) {
    await send("HeapProfiler.collectGarbage");
    const { usedSize } = await send("Runtime.getHeapUsage");
    const objectGroup = "sample";
    const { result } = await send("Runtime.evaluate", {
      expression: "WebSocket.prototype",
      objectGroup,
    });
    const { objects } = await send("Runtime.queryObjects", {
      prototypeObjectId: result.objectId,
      objectGroup,
    });
    const {
      result: { value },
    } = await send("Runtime.callFunctionOn", {
      objectId: objects.objectId,
      functionDeclaration:
        "function(){return [this.length,this.filter(s=>s.readyState===1).length]}",
      returnByValue: true,
    });
    await send("Runtime.releaseObjectGroup", { objectGroup });
    console.log("Web worker", label, {
      heapMiB: Math.round(usedSize / 104857.6) / 10,
      reachable: value[0],
      open: value[1],
    });
    if (label === "settled" && value[0] !== 1)
      throw Error("Old sockets remain reachable");
    if (value[1] !== 1) throw Error("Expected one open socket");
  }
  try {
    await delay(1500);
    await sample(0);
    for (let i = 1; i <= 30; i++) {
      await command("Reconnect to Home Assistant");
      for (let n = 0; n < 100 && home.counts.handshake !== i + 1; n++)
        await delay(100);
      for (let n = 0; n < 100 && home.connections() !== 1; n++)
        await delay(100);
      if (home.connections() !== 1) throw Error("Old socket did not close");
      if (home.counts.handshake !== i + 1) throw Error("Reconnect failed");
      await status("Test Home");
      if (i % 10 === 0) await sample(i);
    }
    await delay(8000);
    await sample("settled");
  } finally {
    await cdp.send("Target.detachFromTarget", { sessionId });
    await cdp.detach();
  }
});
