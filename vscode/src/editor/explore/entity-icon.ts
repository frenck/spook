import type { HomeData } from "../home/home-data.ts";
import type { Leaf } from "./tree/inventory.ts";

function batteryIcon(entity: Leaf["entity"]) {
  if (
    !entity?.id.startsWith("sensor.") ||
    entity.deviceClass !== "battery" ||
    !entity.state.trim()
  )
    return;
  const charge = Number(entity.state);
  if (!Number.isFinite(charge) || charge < 0 || charge > 100) return;
  const level = Math.round(charge / 10) * 10;
  if (!level) return "mdi:battery-alert-variant-outline";
  return level === 100 ? "mdi:battery" : "mdi:battery-" + level;
}

export async function entityIcon(
  data: Pick<HomeData, "domainIcon">,
  { id, entity }: Leaf,
) {
  return (
    entity?.icon ?? batteryIcon(entity) ?? data.domainIcon(entity ?? { id })
  );
}
