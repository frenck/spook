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
  if (sockets.length > 1) return;
  const session = new Session();
  session.connect();
  const file = traffic + ".sample";
  let last;
  setInterval(() => {
    if (!existsSync(file)) return;
    const label = readFileSync(file, "utf8");
    if (!/^((?:tabs-)?[0-9]+|settled)$/.test(label) || label === last) return;
    last = label;
    session.post("HeapProfiler.collectGarbage", {}, (error) => {
      if (error) throw error;
      const { heapUsed, rss, external } = process.memoryUsage();
      const sample = {
        label,
        heapMiB: mib(heapUsed),
        rssMiB: mib(rss),
        externalMiB: mib(external),
        timers: process
          .getActiveResourcesInfo()
          .filter((type) => type === "Timeout").length,
        created: sockets.length,
        reachable: sockets.filter((ref) => ref.deref()).length,
      };
      writeFileSync(file + ".tmp", JSON.stringify(sample));
      renameSync(file + ".tmp", file + label);
    });
  }, 100).unref();
};
