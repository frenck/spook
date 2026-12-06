<script setup lang="ts">
/**
 * Follows what is always on, while it is in the page: asks on a tick that
 * says `energy`, and every ten minutes, so the week moves on after
 * midnight. Draws nothing of its own: what it follows goes to its slot. So
 * Now and Today never ask for it, and leaving Always on stops asking.
 */
import { useXrayAlwaysOn } from "../../composables/xray-energy";

const { alwaysOn, problem, retrying, retry, refresh } = useXrayAlwaysOn();
</script>

<template>
  <slot
    v-bind="{
      alwaysOn,
      problem,
      retrying,
      retry,
      refresh,
    }"
  />
</template>
