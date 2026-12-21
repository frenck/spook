import { t } from "../../i18n.ts";
import type { EditorClient } from "../client.ts";
import { meetsMin } from "../compatibility.ts";
import { mapping } from "../values.ts";

type Request = EditorClient["request"];

export interface Offer {
  readonly id: string;
  readonly version: string;
  readonly homeassistant: string;
}

function available(item: Record<string, unknown>, tag: string) {
  return (
    item.full_name === "frenck/spook" &&
    item.domain === "spook" &&
    item.category === "integration" &&
    item.custom === false &&
    item.installed === false &&
    item.installed_version === "" &&
    (item.status === "default" || item.status === "new") &&
    item.can_install === true &&
    item.available_version === tag
  );
}

// Only offer the matching stable release. Compatibility is negotiated again
// with the installed integration when the editor reconnects.
export async function lookup(
  request: Request,
  homeassistant: string,
  version: string,
): Promise<Offer | undefined> {
  if (!/^[1-9]\d*\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) return;
  const tag = "v" + version;
  const info = await request("marketplace/info");
  if (
    !mapping(info) ||
    info.warning_accepted !== true ||
    info.stage !== "running" ||
    info.disabled_reason !== null
  )
    return;

  const items = await request("marketplace/repositories/list", {
    categories: ["integration"],
  });
  if (!Array.isArray(items) || !items.every(mapping)) return;
  const matches = items.filter(
    (item) => item.full_name === "frenck/spook" || item.domain === "spook",
  );
  if (matches.length !== 1 || !available(matches[0], tag)) return;
  const { id } = matches[0];
  if (typeof id !== "string" || !/^[1-9]\d*$/.test(id)) return;

  // Opening the listing can refresh its metadata. Check the identity again.
  const detail = await request("marketplace/repository/info", {
    repository_id: id,
  });
  if (
    !mapping(detail) ||
    detail.id !== id ||
    !available(detail, tag) ||
    detail.config_flow !== true ||
    detail.beta !== false ||
    detail.selected_tag !== null ||
    detail.replaces_built_in !== false ||
    detail.version_or_commit !== "version" ||
    detail.ref !== tag ||
    typeof detail.default_branch !== "string" ||
    !detail.default_branch ||
    detail.default_branch === tag ||
    !Array.isArray(detail.releases) ||
    !detail.releases.includes(tag) ||
    typeof detail.homeassistant !== "string" ||
    !meetsMin(homeassistant, detail.homeassistant)
  )
    return;
  return { id, version: tag, homeassistant };
}

export async function install(request: Request, offer: Offer): Promise<void> {
  // The same command also updates installed integrations. Recheck after consent.
  const current = await lookup(
    request,
    offer.homeassistant,
    offer.version.slice(1),
  );
  if (current?.id !== offer.id || current.version !== offer.version)
    throw new Error(t("The Marketplace listing changed."));
  const result = await request("marketplace/repository/install", {
    repository: current.id,
    version: current.version,
  });
  if (result !== null) throw new Error(t("Could not confirm installation."));
}
