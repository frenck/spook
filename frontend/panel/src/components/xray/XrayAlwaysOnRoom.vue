<script setup lang="ts">
/**
 * One room through Always on: what is asked, and what shows while it is
 * not there. Like on the whole home: without energy settings nothing is
 * asked, and a read that failed says so, with the way to try again.
 */
import type { XrayEnergy } from "@spook/shared/websocket/xray-energy";
import type { XrayAreaView } from "../../composables/xray-area";
import { useStrings } from "../../composables/strings";
import { useHass } from "../../hass";
import SpookGhost from "../SpookGhost.vue";
import XrayAlwaysOnEmpty from "./XrayAlwaysOnEmpty.vue";
import XrayAlwaysOnFollow from "./XrayAlwaysOnFollow.vue";
import XrayAlwaysOnRoomView from "./XrayAlwaysOnRoomView.vue";
import XrayEnergyWhen from "./XrayEnergyWhen.vue";
import XrayLenses from "./XrayLenses.vue";
import XrayProblem from "./XrayProblem.vue";
import XrayRoomWhere, { type XrayRoomFloor } from "./XrayRoomWhere.vue";

defineProps<{
  view: XrayAreaView & { area: NonNullable<XrayAreaView["area"]> };
  area: { id: string; name: string; icon: string | null };
  floor: XrayRoomFloor | undefined;
  energy: XrayEnergy;
}>();

const t = useStrings();
const hass = useHass();
</script>

<template>
  <div
    v-if="!energy.set_up"
    class="flex min-h-0 flex-1 flex-col overflow-y-auto"
  >
    <div class="flex flex-col items-start gap-3 px-3 pt-4 sm:px-8">
      <div class="flex flex-wrap items-start gap-3">
        <XrayRoomWhere
          :area="area"
          :floor="floor"
          lens="energy"
          class="xray-float"
        />
        <XrayLenses lens="energy" room class="xray-float" />
      </div>
      <XrayEnergyWhen when="always_on" class="xray-float" />
    </div>
    <XrayAlwaysOnEmpty kind="no_settings" />
  </div>

  <XrayAlwaysOnFollow v-else v-slot="follow">
    <div
      v-if="
        follow.problem ||
        !follow.alwaysOn ||
        !follow.alwaysOn.statistics ||
        !follow.alwaysOn.set_up
      "
      class="flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <div class="flex flex-col items-start gap-3 px-3 pt-4 sm:px-8">
        <div class="flex flex-wrap items-start gap-3">
          <XrayRoomWhere
            :area="area"
            :floor="floor"
            lens="energy"
            class="xray-float"
          />
          <XrayLenses lens="energy" room class="xray-float" />
        </div>
        <XrayEnergyWhen when="always_on" class="xray-float" />
      </div>

      <XrayProblem
        v-if="follow.problem"
        :problem="follow.problem"
        :retrying="follow.retrying"
        @retry="follow.retry"
      />
      <div
        v-else-if="!follow.alwaysOn"
        class="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-16 text-center"
        role="status"
        data-xray-loading
      >
        <SpookGhost :light="!hass.themes.darkMode" mood="looking" :size="72" />
        <p class="text-sm text-muted">{{ t("xray.loading") }}</p>
      </div>
      <XrayAlwaysOnEmpty
        v-else-if="!follow.alwaysOn.set_up"
        kind="no_settings"
      />
      <XrayAlwaysOnEmpty
        v-else
        kind="no_statistics"
        @try-again="follow.refresh"
      />
    </div>

    <XrayAlwaysOnRoomView
      v-else
      :view="view"
      :area="area"
      :floor="floor"
      :energy="energy"
      :always-on="follow.alwaysOn"
    />
  </XrayAlwaysOnFollow>
</template>
