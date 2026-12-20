// A hidden Electron window has no OS focus. Without focus emulation VS Code
// can route Undo to a DOM input instead of the editor. Use a private pipe
// to the disposable test process so there is no listening debugging port.
import { spawn } from "node:child_process";

const [executable, ...args] = process.argv.slice(2);
const child = spawn(
  executable,
  [...args, "--hidden-window", "--remote-debugging-pipe"],
  { stdio: ["ignore", "inherit", "inherit", "pipe", "pipe"] },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => child.kill(signal));

let next = 0;
const [input, output] = child.stdio.slice(3);
function fail(error) {
  console.error("Could not focus the desktop test window", error.message);
  process.exitCode = 1;
  child.kill();
}
input.on("error", fail);
output.on("error", fail);
function send(method, params, sessionId) {
  input.write(JSON.stringify({ id: ++next, method, params, sessionId }) + "\0");
}
let buffer = "";
output.setEncoding("utf8").on("data", (chunk) => {
  const messages = (buffer + chunk).split("\0");
  buffer = messages.pop();
  for (const raw of messages) {
    const { error, method, params } = JSON.parse(raw);
    if (error) return fail(error);
    if (method === "Target.targetCreated" && params.targetInfo.type === "page")
      send("Target.attachToTarget", {
        targetId: params.targetInfo.targetId,
        flatten: true,
      });
    if (method === "Target.attachedToTarget")
      send(
        "Emulation.setFocusEmulationEnabled",
        { enabled: true },
        params.sessionId,
      );
  }
});
child.once("exit", (code) => {
  process.exitCode ||= code ?? 1;
});
send("Target.setDiscoverTargets", { discover: true });
