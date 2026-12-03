<script setup lang="ts">
/**
 * The export of every device and entity: one press, one file. Asks the
 * backend for the rows on every press, so the file is the home as it is
 * at that moment.
 */
import { fetchInventory } from "@spook/shared/websocket/inventory-list";
import { onScopeDispose, ref } from "vue";
import PanelCard from "./PanelCard.vue";
import { problemOf, RETRY_AFTER } from "../composables/rules";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";
import {
  INVENTORY_DOCUMENTATION,
  inventoryFile,
  saveFile,
  type InventoryFormat,
} from "../inventory";

const hass = useHass();
const t = useStrings();
const toast = useToast();

const FORMATS: { format: InventoryFormat; icon: string }[] = [
  { format: "entities", icon: "i-mdi-file-delimited-outline" },
  { format: "devices", icon: "i-mdi-file-delimited-outline" },
  { format: "json", icon: "i-mdi-code-json" },
];

// Spook reloads in seconds. Still not there after a minute, it is not on
// its way: an install that did not load the command answers the same as
// one that has not yet. The button stops spinning and says so.
const MAX_ATTEMPTS = 12;

// The format being made right now: one at a time, the buttons wait.
const making = ref<InventoryFormat>();
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let gone = false;

const download = async (format: InventoryFormat, attempt = 1) => {
  retryTimer = undefined;
  making.value = format;
  try {
    saveFile(inventoryFile(await fetchInventory(hass.value), format));
  } catch (error) {
    // Spook reloads, or Home Assistant starts: asked too early, not
    // refused. The button keeps spinning and asks again in a moment,
    // unless the page went.
    if (problemOf(error) === "not_loaded" && attempt < MAX_ATTEMPTS) {
      if (!gone) {
        retryTimer = setTimeout(
          () => void download(format, attempt + 1),
          RETRY_AFTER,
        );
        return;
      }
    } else {
      toast.add({
        color: "error",
        icon: "i-mdi-alert-circle-outline",
        title: t("inventory.failed"),
        description: (error as { message?: string } | undefined)?.message,
      });
    }
  }

  making.value = undefined;
};

onScopeDispose(() => {
  gone = true;
  clearTimeout(retryTimer);
});
</script>

<template>
  <PanelCard
    :title="t('inventory.title')"
    icon="i-mdi-tray-arrow-down"
    data-inventory
  >
    <div class="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
      <p class="text-[13px]/snug text-muted">
        {{ t("inventory.intro") }}
        <a
          :href="INVENTORY_DOCUMENTATION"
          target="_blank"
          rel="noreferrer"
          class="text-primary hover:underline"
        >
          {{ t("inventory.learn_more") }}
        </a>
      </p>
      <div class="flex flex-wrap gap-2">
        <UButton
          v-for="{ format, icon } in FORMATS"
          :key="format"
          :icon="icon"
          :loading="making === format"
          :disabled="making !== undefined && making !== format"
          size="sm"
          variant="soft"
          color="neutral"
          :data-inventory-format="format"
          @click="download(format)"
        >
          {{ t(`inventory.formats.${format}`) }}
        </UButton>
      </div>
    </div>
  </PanelCard>
</template>
