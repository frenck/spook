import type { Remote } from "../../connection/session.ts";
import { type ReloadTarget, reloadTargets } from "./reloads.ts";

// Every operation here is a plain Home Assistant service call over the
// `call_service` command. Home Assistant answers a blocking call once its
// handler has returned, which says different things for each service:
//
// - check_config: the check has run. It raises when the configuration is
//   not valid, so success means no errors were found.
// - a reload: the reload has run. Problems in the files are logged, they do
//   not fail the call.
// - restart: Home Assistant accepted the restart and started stopping. It is
//   not back yet. It refuses first when the configuration is not valid.
//
// No operation here stops or reboots the host.

function callService(remote: Remote, domain: string, service: string) {
  return remote.client.request("call_service", { domain, service });
}

export async function reloadsOffered(remote: Remote) {
  return reloadTargets(await remote.client.request("get_services"));
}

export function checkConfiguration(remote: Remote) {
  return callService(remote, "homeassistant", "check_config");
}

export function reload(remote: Remote, target: ReloadTarget) {
  return callService(remote, target.domain, target.service);
}

export function restart(remote: Remote) {
  return callService(remote, "homeassistant", "restart");
}
