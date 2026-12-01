<script setup lang="ts">
/**
 * Settings: Spook's own settings, and its preview features, each with its
 * switch. The switches are the same as in Home Assistant's Labs, live both
 * ways: switched there, it shows up here by itself.
 */
import { computed, ref } from "vue";
import LowBatteryLevelCard from "../components/LowBatteryLevelCard.vue";
import PanelCard from "../components/PanelCard.vue";
import PreviewFeatureRow from "../components/PreviewFeatureRow.vue";
import { useSpookLabs } from "../composables/labs";
import { usePreviewFeatureStrings, useStrings } from "../composables/strings";
import { navigateInHomeAssistant } from "../hass";
import {
  confirmationOf,
  LABS_PATH,
  PANEL_FEATURE,
  type PreviewFeature,
} from "../labs";

const t = useStrings();
const { t: labs, ready } = usePreviewFeatureStrings();
const toast = useToast();
const { features, loaded, failed, busy, setFeature } = useSpookLabs();

// Labs in the main window. A middle click still opens a tab of its own.
const openLabs = (event: MouseEvent) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
    return;
  }
  if (navigateInHomeAssistant(LABS_PATH)) {
    event.preventDefault();
  }
};

// A switch that asks first, while it asks.
const asking = ref<{
  feature: PreviewFeature;
  enabled: boolean;
  text: string;
  panel: boolean;
}>();
const confirmOpen = computed({
  get: () => asking.value !== undefined,
  set: (open: boolean) => {
    if (!open) {
      asking.value = undefined;
    }
  },
});

const change = async (feature: PreviewFeature, enabled: boolean) => {
  try {
    await setFeature(feature, enabled);
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("settings_page.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
    return;
  }

  // The panel is gone now, for everybody. Labs is where it comes back.
  if (feature.preview_feature === PANEL_FEATURE && !enabled) {
    navigateInHomeAssistant(LABS_PATH);
  }
};

// A feature newer than the strings goes by its key rather than by nothing.
const nameOf = (feature: PreviewFeature) =>
  labs(`${feature.preview_feature}.name`) || feature.preview_feature;

const flip = (feature: PreviewFeature, enabled: boolean) => {
  // Without the strings of now, a missing sentence would pass for a switch
  // that asks nothing. The switches wait for them; this is the last guard.
  if (!ready.value) {
    return;
  }

  const confirmation = confirmationOf(
    feature.preview_feature,
    enabled,
    (key) => labs(key) !== "",
  );
  if (!confirmation) {
    void change(feature, enabled);
    return;
  }

  asking.value = {
    feature,
    enabled,
    panel: confirmation.panel,
    text: confirmation.panel ? t(confirmation.key) : labs(confirmation.key),
  };
};

const confirm = () => {
  const asked = asking.value;
  asking.value = undefined;
  if (asked) {
    void change(asked.feature, asked.enabled);
  }
};

const confirmTitle = computed(() => {
  const asked = asking.value;
  if (!asked) {
    return "";
  }
  if (asked.panel) {
    return t("settings_page.panel_off.title");
  }
  const name = nameOf(asked.feature);
  return asked.enabled
    ? t("settings_page.confirm.enable", { name })
    : t("settings_page.confirm.disable", { name });
});
</script>

<template>
  <div class="flex flex-col gap-4">
    <UAlert
      v-if="failed"
      color="warning"
      variant="soft"
      icon="i-mdi-ghost-off-outline"
      :title="t('settings_page.failed')"
      data-problem
    />

    <p class="text-sm text-muted">{{ t("settings_page.intro") }}</p>

    <LowBatteryLevelCard />

    <template v-if="loaded">
      <PanelCard
        :title="t('settings_page.previews.title')"
        icon="i-mdi-flask-outline"
        data-previews
      >
        <template #aside>
          <UButton
            :href="LABS_PATH"
            external
            size="xs"
            variant="ghost"
            color="neutral"
            trailing-icon="i-mdi-arrow-top-right"
            data-labs
            @click="openLabs"
          >
            {{ t("settings_page.previews.open_labs") }}
          </UButton>
        </template>

        <p
          class="border-b border-muted px-4 py-3 text-[13px]/snug text-muted sm:px-5"
        >
          {{ t("settings_page.previews.intro") }}
        </p>

        <PreviewFeatureRow
          v-for="feature in features"
          :key="feature.preview_feature"
          :feature="feature"
          :name="nameOf(feature)"
          :description="labs(`${feature.preview_feature}.description`)"
          :busy="busy.has(feature.preview_feature)"
          :disabled="!ready"
          @switch="(enabled) => flip(feature, enabled)"
        />

        <p
          v-if="features.length === 0"
          class="px-4 py-6 text-center text-[13px] text-muted sm:px-5"
          data-empty
        >
          {{ t("settings_page.previews.empty") }}
        </p>
      </PanelCard>
    </template>

    <UModal
      v-model:open="confirmOpen"
      :title="confirmTitle"
      :description="asking?.text"
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            color="neutral"
            variant="ghost"
            data-cancel
            @click="confirmOpen = false"
          >
            {{ t("settings_page.confirm.cancel") }}
          </UButton>
          <UButton
            :color="asking?.panel ? 'error' : 'primary'"
            data-go
            @click="confirm"
          >
            {{
              asking?.enabled
                ? t("settings_page.confirm.switch_on")
                : t("settings_page.confirm.switch_off")
            }}
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>
