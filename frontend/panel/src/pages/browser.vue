<script setup lang="ts">
/**
 * This browser: what holds for the browser the panel is open in, and for no
 * other. Kept in a cookie of the browser, never in Home Assistant.
 *
 * For now one thing: the dashboard this browser opens on. Spook's dashboard
 * bundle does the opening.
 */
import { computed } from "vue";
import PanelCard from "../components/PanelCard.vue";
import { dashboardChoices } from "../browser-dashboard";
import { useBrowserDashboard } from "../composables/browser-dashboard";
import { useStrings } from "../composables/strings";
import { useHass } from "../hass";

const t = useStrings();
const hass = useHass();
const toast = useToast();
const { dashboard, pick } = useBrowserDashboard();

const choices = computed(() =>
  dashboardChoices(hass.value.panels, hass.value.localize),
);

// Gone, or never there for this person: Home Assistant opens its own
// default in its place, so the page says that.
const gone = computed(
  () =>
    dashboard.value !== undefined &&
    !choices.value.some((choice) => choice.path === dashboard.value),
);

// A dashboard that is gone stays in the list, under its address, so the
// field shows what this browser holds.
const items = computed(() => [
  ...choices.value.map((choice) => ({
    label: choice.name,
    value: choice.path,
  })),
  ...(gone.value ? [{ label: dashboard.value!, value: dashboard.value! }] : []),
]);

const choose = (path: string | undefined) => {
  if (!pick(path)) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("browser_page.refused"),
    });
  }
};
</script>

<template>
  <div class="flex flex-col gap-4">
    <p class="text-sm text-muted">{{ t("browser_page.intro") }}</p>

    <PanelCard
      :title="t('browser_page.opens_on.title')"
      icon="i-mdi-tablet-dashboard"
      data-opens-on
    >
      <div
        class="flex flex-col gap-3 border-b border-muted px-4 py-3.5 sm:flex-row sm:items-start sm:gap-6 sm:px-5"
      >
        <div class="min-w-0 flex-1">
          <label
            for="browser-dashboard"
            class="mb-0.5 block text-sm font-medium text-highlighted"
          >
            {{ t("browser_page.opens_on.name") }}
          </label>
          <p class="text-[13px]/snug text-muted">
            {{ t("browser_page.opens_on.description") }}
          </p>
        </div>

        <div class="flex shrink-0 items-center gap-2">
          <USelect
            id="browser-dashboard"
            :model-value="dashboard"
            :items="items"
            :placeholder="t('browser_page.opens_on.default')"
            trailing-icon="i-mdi-chevron-down"
            selected-icon="i-mdi-check"
            size="sm"
            class="w-56"
            data-dashboard
            @update:model-value="(path: string) => choose(path)"
          />
          <UButton
            size="sm"
            variant="ghost"
            color="neutral"
            icon="i-mdi-close"
            :disabled="dashboard === undefined"
            :aria-label="t('browser_page.opens_on.clear')"
            :title="t('browser_page.opens_on.clear')"
            data-clear
            @click="choose(undefined)"
          />
        </div>
      </div>

      <UAlert
        v-if="gone"
        color="warning"
        variant="subtle"
        icon="i-mdi-alert-outline"
        :title="t('browser_page.opens_on.gone')"
        class="rounded-none border-0 border-b border-muted"
        data-gone
      />

      <p class="px-4 py-3 text-[13px]/snug text-muted sm:px-5" data-note>
        {{ t("browser_page.opens_on.note") }}
      </p>
    </PanelCard>
  </div>
</template>
