import { setTimeout as delay } from "node:timers/promises";

import { checkHeap } from "../budgets.ts";
import { testHome } from "./home.mjs";
import { workbench } from "./workbench.mjs";

function workerCommands(cdp, sessionId) {
  let nextId = 0;
  return async function send(method, params = {}) {
    const id = ++nextId;
    const message = JSON.stringify({ method, params, id });
    const reply = Promise.withResolvers();
    const timeout = Promise.withResolvers();
    function receive(event) {
      if (event.sessionId !== sessionId) return;
      try {
        const response = JSON.parse(event.message);
        if (response.id !== id) return;
        if (response.error) reply.reject(Error(response.error.message));
        else reply.resolve(response.result);
      } catch (error) {
        reply.reject(error);
      }
    }
    const timer = setTimeout(
      () => timeout.reject(Error("Worker timeout " + method)),
      10000,
    );
    try {
      // The worker can answer before the browser acknowledges forwarding.
      cdp.on("Target.receivedMessageFromTarget", receive);
      const [result] = await Promise.race([
        Promise.all([
          reply.promise,
          cdp.send("Target.sendMessageToTarget", { sessionId, message }),
        ]),
        timeout.promise,
      ]);
      return result;
    } finally {
      clearTimeout(timer);
      cdp.off("Target.receivedMessageFromTarget", receive);
    }
  };
}

async function sample(send, label) {
  await send("HeapProfiler.collectGarbage");
  const { usedSize } = await send("Runtime.getHeapUsage");
  const objectGroup = "sample";
  let value;
  try {
    const { result } = await send("Runtime.evaluate", {
      expression: "WebSocket.prototype",
      objectGroup,
    });
    const { objects } = await send("Runtime.queryObjects", {
      prototypeObjectId: result.objectId,
      objectGroup,
    });
    ({
      result: { value },
    } = await send("Runtime.callFunctionOn", {
      objectId: objects.objectId,
      functionDeclaration:
        "function(){return [this.length,this.filter(s=>s.readyState===1).length]}",
      returnByValue: true,
    }));
  } finally {
    await send("Runtime.releaseObjectGroup", { objectGroup });
  }
  console.log("Web worker", label, {
    heapMiB: Math.round(usedSize / 104857.6) / 10,
    reachable: value[0],
    open: value[1],
  });
  if (label === "settled" && value[0] !== 1)
    throw Error("Old sockets remain reachable");
  if (value[1] !== 1) throw Error("Expected one open socket");
  return usedSize / 1048576;
}

await workbench(testHome, async ({ home, page, command, status }) => {
  await command("Connect to Home Assistant");
  await page.getByPlaceholder("https://home.example.com").fill(home.url);
  await page.keyboard.press("Enter");
  await status("Test Home");
  const browser = page.context().browser();
  const cdp = await browser.newBrowserCDPSession();
  try {
    const { targetInfos } = await cdp.send("Target.getTargets");
    // The isolated workbench has one worker. Confirm it owns the connection.
    const workers = targetInfos.filter((t) => t.type === "worker");
    if (workers.length !== 1) throw Error("Cannot identify extension worker");
    const { sessionId } = await cdp.send("Target.attachToTarget", {
      targetId: workers[0].targetId,
    });
    const send = workerCommands(cdp, sessionId);
    try {
      await delay(1500);
      const initial = await sample(send, 0);
      for (let i = 1; i <= 30; i++) {
        await command("Reconnect to Home Assistant");
        for (let n = 0; n < 100 && home.counts.handshake !== i + 1; n++)
          await delay(100);
        for (let n = 0; n < 100 && home.connections() !== 1; n++)
          await delay(100);
        if (home.connections() !== 1) throw Error("Old socket did not close");
        if (home.counts.handshake !== i + 1) throw Error("Reconnect failed");
        await status("Test Home");
        if (i % 10 === 0) await sample(send, i);
      }
      await delay(8000);
      checkHeap("Web", initial, await sample(send, "settled"));
    } finally {
      await cdp.send("Target.detachFromTarget", { sessionId });
    }
  } finally {
    await cdp.detach();
  }
});
