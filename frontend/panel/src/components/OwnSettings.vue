<script setup lang="ts">
/**
 * Spook's own settings, by what they are about, each in a card. Followed
 * live: changed in another tab, or by another administrator, the field
 * shows it.
 */
import { computed } from "vue";
import PanelCard from "./PanelCard.vue";
import SettingIconRow from "./SettingIconRow.vue";
import SettingNumberRow from "./SettingNumberRow.vue";
import SettingSwitchRow from "./SettingSwitchRow.vue";
import SettingTextRow from "./SettingTextRow.vue";
import { useSpookSettings } from "../composables/settings";
import { useStrings } from "../composables/strings";
import { XRAY_ICON } from "../spook-icons";

const t = useStrings();
const { settings, problem, update, heard } = useSpookSettings();

// The name of Home Assistant's own button goes in bold, in the middle of the
// sentence: the sentence is cut where it goes, whatever the language puts
// around it.
const PLACE = "\u0000";
const perPerson = computed(() => {
  const [before = "", after = ""] = t(
    "settings_page.xray.in_sidebar.per_person",
    {
      edit_sidebar: PLACE,
    },
  ).split(PLACE);
  return { before, after };
});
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
        :title="t('settings_page.xray.title')"
        :icon="XRAY_ICON"
        data-xray
      >
        <SettingSwitchRow
          setting="xray_in_sidebar"
          :saved="settings.xray_in_sidebar"
          :name="t('settings_page.xray.in_sidebar.name')"
          :description="t('settings_page.xray.in_sidebar.description')"
          icon="i-mdi-page-layout-sidebar-left"
          :update="update"
        >
          <p class="mt-1.5 text-[13px]/snug text-muted" data-per-person>
            {{ perPerson.before
            }}<strong class="font-semibold text-highlighted">{{
              t("settings_page.xray.in_sidebar.edit_sidebar")
            }}</strong
            >{{ perPerson.after }}
          </p>
        </SettingSwitchRow>
        <div
          class="border-t border-muted px-4 pt-3 pb-4 sm:ps-17.5 sm:pe-5"
          data-xray-preview
        >
          <p class="mb-2 text-xs text-dimmed">
            {{ t("settings_page.xray.in_sidebar.preview") }}
          </p>
          <!-- Home Assistant's own colours of a selected item. -->
          <div
            class="flex h-10 w-50 items-center gap-4 rounded-sm bg-[rgb(3_169_244/0.14)] px-3 text-sm font-medium text-[#03a9f4]"
            aria-hidden="true"
          >
            <UIcon :name="XRAY_ICON" class="size-5.5" />
            {{ t("xray.title") }}
          </div>
        </div>
      </PanelCard>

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
          :update="update"
          :heard="heard"
        />
        <SettingIconRow
          :saved="settings.browser_tab_icon"
          :name="t('settings_page.browser_tab.icon.name')"
          :description="t('settings_page.browser_tab.icon.description')"
          :update="update"
        />
      </PanelCard>
    </template>
  </div>
</template>
