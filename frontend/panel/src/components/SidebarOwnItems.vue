<script setup lang="ts">
/**
 * Spook's own items in the sidebar: its panel and X-ray, each with its
 * switch, and how they look. Two of Spook's settings, followed live like on
 * the Settings page.
 */
import PanelCard from "./PanelCard.vue";
import SettingSwitchRow from "./SettingSwitchRow.vue";
import { useSpookSettings } from "../composables/settings";
import { useStrings } from "../composables/strings";
import { GHOST_ICON, XRAY_ICON } from "../spook-icons";

const t = useStrings();
const { settings, problem, update } = useSpookSettings();
</script>

<template>
  <!-- Above the card, not in its place: a switch with a save waiting
       stays, and saves it once Spook is back. -->
  <UAlert
    v-if="problem"
    color="warning"
    variant="soft"
    icon="i-mdi-ghost-off-outline"
    :title="t(`settings_page.own.problems.${problem}`)"
    data-own-items-problem
  />
  <PanelCard
    v-if="settings"
    :title="t('sidebar_page.own_items.title')"
    :icon="GHOST_ICON"
    data-own-items
  >
    <SettingSwitchRow
      setting="panel_in_sidebar"
      :saved="settings.panel_in_sidebar"
      :name="t('sidebar_page.own_items.panel.name')"
      :description="t('sidebar_page.own_items.panel.description')"
      :icon="GHOST_ICON"
      :update="update"
    />
    <SettingSwitchRow
      setting="xray_in_sidebar"
      :saved="settings.xray_in_sidebar"
      :name="t('sidebar_page.own_items.xray.name')"
      :description="t('sidebar_page.own_items.xray.description')"
      :icon="XRAY_ICON"
      :update="update"
    />
    <div
      class="border-t border-muted px-4 pt-3 pb-4 sm:ps-17.5 sm:pe-5"
      data-own-items-preview
    >
      <p class="mb-2 text-xs text-dimmed">
        {{ t("sidebar_page.own_items.preview") }}
      </p>
      <!-- Home Assistant's own colours of an item that is not selected.
           Only what is switched on. -->
      <div class="flex w-50 flex-col gap-1" aria-hidden="true">
        <div
          v-if="settings.panel_in_sidebar"
          class="flex h-10 items-center gap-4 rounded-sm px-3 text-sm font-medium text-highlighted"
          data-preview-item="panel"
        >
          <UIcon :name="GHOST_ICON" class="size-5.5 text-muted" />
          <!-- A name, the same in every language. -->
          Spook
        </div>
        <div
          v-if="settings.xray_in_sidebar"
          class="flex h-10 items-center gap-4 rounded-sm px-3 text-sm font-medium text-highlighted"
          data-preview-item="xray"
        >
          <UIcon :name="XRAY_ICON" class="size-5.5 text-muted" />
          {{ t("xray.title") }}
        </div>
      </div>
    </div>
  </PanelCard>
</template>
