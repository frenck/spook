<script setup lang="ts">
/**
 * Spook's own settings, by what they are about, each in a card. Followed
 * live: changed in another tab, or by another administrator, the field
 * shows it.
 */
import { BROWSER_TAB_TITLE_LONGEST } from "@spook/shared/websocket/settings-update";
import PanelCard from "./PanelCard.vue";
import SettingNumberRow from "./SettingNumberRow.vue";
import SettingSwitchRow from "./SettingSwitchRow.vue";
import SettingTextRow from "./SettingTextRow.vue";
import { useSpookSettings } from "../composables/settings";
import { useStrings } from "../composables/strings";

const t = useStrings();
const { settings, problem, update, heard } = useSpookSettings();
</script>

<template>
  <div class="flex flex-col gap-4" data-own-settings>
    <!-- Above the cards, not in their place: a field with an edit waiting
         stays, and saves it once Spook is back. -->
    <UAlert
      v-if="problem"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t(`settings_page.own.problems.${problem}`)"
      data-problem
    />

    <template v-if="settings">
      <PanelCard
        :title="t('settings_page.batteries.title')"
        icon="i-mdi-battery-alert-variant-outline"
        data-batteries
      >
        <SettingNumberRow
          setting="low_battery_level"
          :saved="settings.low_battery_level"
          :name="t('settings_page.batteries.level.name')"
          :description="t('settings_page.batteries.level.description')"
          unit="%"
          :update="update"
          :heard="heard"
        />
      </PanelCard>

      <PanelCard
        :title="t('settings_page.happiness.title')"
        icon="i-mdi-heart-pulse"
        data-happiness
      >
        <SettingNumberRow
          setting="happiness_counts_after_hours"
          :saved="settings.happiness_counts_after_hours"
          :name="t('settings_page.happiness.counts_after.name')"
          :description="t('settings_page.happiness.counts_after.description')"
          :unit="t('settings_page.units.hours')"
          :update="update"
          :heard="heard"
        />
        <SettingNumberRow
          setting="backup_late_days"
          :saved="settings.backup_late_days"
          :name="t('settings_page.happiness.backup_late.name')"
          :description="t('settings_page.happiness.backup_late.description')"
          :unit="t('settings_page.units.days')"
          :update="update"
          :heard="heard"
        />
      </PanelCard>

      <PanelCard
        :title="t('settings_page.integrations.title')"
        icon="i-mdi-puzzle-outline"
        data-integrations
      >
        <SettingNumberRow
          setting="failed_integrations_after_minutes"
          :saved="settings.failed_integrations_after_minutes"
          :name="t('settings_page.integrations.failed_after.name')"
          :description="
            t('settings_page.integrations.failed_after.description')
          "
          :unit="t('settings_page.units.minutes')"
          :update="update"
          :heard="heard"
        />
      </PanelCard>

      <PanelCard
        :title="t('settings_page.repairs.title')"
        icon="i-mdi-wrench-outline"
        data-repairs
      >
        <SettingNumberRow
          setting="unused_custom_integrations_grace_days"
          :saved="settings.unused_custom_integrations_grace_days"
          :name="t('settings_page.repairs.unused_custom_integrations.name')"
          :description="
            t('settings_page.repairs.unused_custom_integrations.description')
          "
          :unit="t('settings_page.units.days')"
          :update="update"
          :heard="heard"
        />
        <SettingNumberRow
          setting="tidiness_grace_days"
          :saved="settings.tidiness_grace_days"
          :name="t('settings_page.repairs.tidiness.name')"
          :description="t('settings_page.repairs.tidiness.description')"
          :unit="t('settings_page.units.days')"
          :update="update"
          :heard="heard"
        />
      </PanelCard>

      <PanelCard
        :title="t('settings_page.discovery.title')"
        icon="i-mdi-radar"
        data-discovery
      >
        <SettingSwitchRow
          setting="discovery"
          :saved="settings.discovery"
          :name="t('settings_page.discovery.find_devices.name')"
          :description="t('settings_page.discovery.find_devices.description')"
          :update="update"
        />
      </PanelCard>

      <PanelCard
        :title="t('settings_page.browser_tab.title')"
        icon="i-mdi-tab"
        data-browser-tab
      >
        <p
          class="border-b border-muted px-4 py-3 text-[13px]/snug text-muted sm:px-5"
        >
          {{ t("settings_page.browser_tab.intro") }}
        </p>
        <SettingTextRow
          setting="browser_tab_title"
          :saved="settings.browser_tab_title"
          :name="t('settings_page.browser_tab.tab_title.name')"
          :description="t('settings_page.browser_tab.tab_title.description')"
          placeholder="Home Assistant"
          :maxlength="BROWSER_TAB_TITLE_LONGEST"
          :update="update"
          :heard="heard"
        />
        <SettingTextRow
          setting="browser_tab_icon"
          :saved="settings.browser_tab_icon"
          :name="t('settings_page.browser_tab.icon.name')"
          :description="t('settings_page.browser_tab.icon.description')"
          placeholder="/local/tab.png"
          :update="update"
          :heard="heard"
        >
          <template #aside>
            <!-- The icon as the tab shows it: a file that is not there, or
                 not an image, shows as broken here too. -->
            <img
              v-if="settings.browser_tab_icon"
              :src="settings.browser_tab_icon"
              alt=""
              class="size-5 object-contain"
              data-icon-preview
            />
          </template>
        </SettingTextRow>
      </PanelCard>
    </template>
  </div>
</template>
