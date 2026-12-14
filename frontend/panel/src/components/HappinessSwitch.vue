<script setup lang="ts">
/**
 * The switch of a check of Spook's happiness that can be left out of the
 * number: off for one that fails and does not fit this home, and on again
 * for one that is off.
 *
 * A check switched off leaves the list it was in, so a toast says where it
 * went, with the way back.
 */
import type { HappinessCheck } from "@spook/shared/websocket/happiness-subscribe";
import { updateSpookHappiness } from "@spook/shared/websocket/happiness-update";
import { computed, ref } from "vue";
import { useEntityStrings, useStrings } from "../composables/strings";
import { checkStrings } from "../happiness";
import { useHass } from "../hass";

const props = defineProps<{
  checkKey: string;
  check: HappinessCheck;
  /** Next to the button of the page, so as big. */
  prominent?: boolean;
}>();

const hass = useHass();
const t = useStrings();
const entity = useEntityStrings();
const toast = useToast();

const busy = ref(false);

const turnsOn = computed(() => props.check.state === "off");

// Never by its failing name: what is switched is the check, not what it
// found.
const name = computed(
  () =>
    t(`${checkStrings(props.checkKey, props.check)}.name`) || props.checkKey,
);
const label = computed(() =>
  t(`happiness.switch.${turnsOn.value ? "on" : "off"}`),
);

/** Switches a check, and resolves with whether Home Assistant took it. */
const change = async (key: string, enabled: boolean): Promise<boolean> => {
  busy.value = true;
  try {
    await updateSpookHappiness(hass.value, { [key]: enabled });
    return true;
  } catch (error) {
    toast.add({
      color: "error",
      icon: "i-mdi-alert-circle-outline",
      title: t("happiness.switch.refused"),
      description: (error as { message?: string } | undefined)?.message,
    });
    return false;
  } finally {
    busy.value = false;
  }
};

const press = async () => {
  // Held on to: once the check is off, this button can be the one of the
  // next check in the list.
  const key = props.checkKey;
  const title = t("happiness.switch.switched_off", { check: name.value });
  const lens =
    entity(`sensor.happiness_${props.check.lens}.name`) || props.check.lens;
  const enabled = turnsOn.value;

  if (!(await change(key, enabled)) || enabled) {
    return;
  }

  toast.add({
    icon: "i-mdi-toggle-switch-off-outline",
    title,
    description: t("happiness.switch.where", { lens }),
    actions: [
      {
        label: t("repairs.undo"),
        color: "neutral",
        variant: "outline",
        onClick: () => void change(key, true),
      },
    ],
  });
};
</script>

<template>
  <UButton
    :size="prominent ? 'lg' : 'xs'"
    color="neutral"
    :variant="turnsOn ? 'outline' : 'ghost'"
    :aria-label="`${label}: ${name}`"
    :loading="busy"
    :data-switch="turnsOn ? 'on' : 'off'"
    @click="press"
  >
    {{ label }}
  </UButton>
</template>
