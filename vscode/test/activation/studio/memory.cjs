// Test extension host only. Collect aggregate measurements in-process.
// No debugging port, heap snapshots, socket URLs or message contents.
const {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
} = require("node:fs");
const { Session } = require("node:inspector");
const sockets = [];
const mib = (bytes) => Math.round(bytes / 104857.6) / 10;
module.exports = (socket, traffic) => {
  sockets.push(new WeakRef(socket));
  if (sockets.length === 1) startSampling(traffic);
};

// Keep the sampling callbacks outside the scope of any live socket.
function startSampling(traffic) {
  const session = new Session();
  session.connect();
  const file = traffic + ".sample";
  let last;
  const timer = setInterval(() => {
    if (!existsSync(file)) return;
    const label = readFileSync(file, "utf8");
    if (!/^((?:tabs-)?[0-9]+|settled)$/.test(label) || label === last) return;
    last = label;
    collect(label, Date.now() + 8000);
  }, 100).unref();

  function collect(label, deadline) {
    session.post("HeapProfiler.collectGarbage", {}, (error) => {
      if (error) throw error;
      const reachable = sockets.filter((ref) => ref.deref()).length;
      const latestOpen = sockets.at(-1).deref()?.readyState === WebSocket.OPEN;
      // Weak references stay alive for this turn. Let pending close callbacks
      // run before collecting again, within the original settling window.
      if (label === "settled" && reachable > 1 && Date.now() < deadline) {
        setTimeout(() => collect(label, deadline), 500).unref();
        return;
      }
      const { heapUsed, rss, external } = process.memoryUsage();
      const sample = {
        label,
        heapMiB: heapUsed / 1048576,
        rssMiB: mib(rss),
        externalMiB: mib(external),
        timers: process
          .getActiveResourcesInfo()
          .filter((type) => type === "Timeout").length,
        created: sockets.length,
        reachable,
        latestOpen,
      };
      if (label === "settled") {
        clearInterval(timer);
        // Disconnecting inside the inspector callback can deadlock Node.
        setImmediate(() => session.disconnect());
      }
      writeFileSync(file + ".tmp", JSON.stringify(sample));
      renameSync(file + ".tmp", file + label);
    });
  }
}
