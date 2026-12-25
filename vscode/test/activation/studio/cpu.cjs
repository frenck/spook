// Profile the disposable extension host only. No inspector network listener.
const { readFileSync, renameSync, watch, writeFileSync } = require("node:fs");
const { Session } = require("node:inspector");
let started = false;

module.exports = (file) => {
  if (started) return;
  started = true;
  const session = new Session();
  session.connect();
  let active;
  let before;
  const watcher = watch(file, { persistent: false }, () => {
    const phase = readFileSync(file, "utf8");
    if (phase === "stop" && active) {
      const label = active;
      active = undefined;
      const cpu = process.cpuUsage(before);
      session.post("Profiler.stop", (error, { profile }) => {
        if (error) throw error;
        writeFileSync(
          file + "." + label + ".cpuprofile",
          JSON.stringify(profile),
        );
        // The other side reads it as soon as it is there, so all at once.
        const result = file + "." + label + ".json";
        writeFileSync(result + ".tmp", JSON.stringify(cpu));
        renameSync(result + ".tmp", result);
        if (label === "idle") {
          watcher.close();
          setImmediate(() => session.disconnect());
        }
      });
    } else if (!active && ["editing", "idle"].includes(phase)) {
      active = phase;
      session.post("Profiler.start", (error) => {
        if (error) throw error;
        before = process.cpuUsage();
        writeFileSync(file + "." + phase + ".started", "");
      });
    }
  });
  session.post("Profiler.enable");
};
