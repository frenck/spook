import { t } from "../../../i18n.ts";
// DeviceExtension allows arbitrary public registry properties. Offer metadata
// only, leaving out hardware identifiers, connections, URLs and legacy fields.
const device = {
  name: "Device name supplied by the integration.",
  name_by_user: "Custom device name, if set.",
  manufacturer: "Device manufacturer, if known.",
  model: "Device model name, if known.",
  model_id: "Manufacturer’s model code, if known.",
  hw_version: "Hardware version, if reported.",
  sw_version: "Software or firmware version, if reported.",
  entry_type: "Registry entry type, such as a service.",
  area_id: "ID of the area assigned to the device, if any.",
  labels: "Set of label IDs assigned to the device.",
  config_entry_id: "ID of the configuration entry that owns the device.",
  config_subentry_id: "ID of the owning configuration subentry, if any.",
  disabled_by: "What disabled the device, or none if enabled.",
  created_at: "When the device was added to the registry.",
  modified_at: "When the device registry entry was last updated.",
};

// ConfigEntryExtension rejects any attribute outside this list.
const configEntry = {
  domain: "Integration domain.",
  title: "Title of the configuration entry.",
  state: "Current setup state of the configuration entry.",
  source: "How the configuration entry was created.",
  disabled_by: "What disabled the configuration entry, or none if enabled.",
  pref_disable_polling: "Whether polling is disabled for this entry.",
};

export function attributeChoices(name: string) {
  const fields =
    name === "device_attr" || name === "is_device_attr"
      ? device
      : name === "config_entry_attr"
        ? configEntry
        : undefined;
  if (!fields) return [];
  return Object.entries(fields).map(([name, description]) => ({
    name,
    description: t(description),
  }));
}
