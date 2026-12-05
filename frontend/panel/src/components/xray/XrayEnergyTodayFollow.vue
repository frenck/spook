<script setup lang="ts">
/**
 * Follows what the home used today, while it is in the page: asks the
 * recorder's statistics on a tick that says `energy`, and every five
 * minutes. Draws nothing of its own: what it follows goes to its slot. So
 * Now never asks for statistics, and leaving Today stops asking.
 */
import { useXrayEnergyToday } from "../../composables/xray-energy";

const { today, problem, retrying, retry } = useXrayEnergyToday();
</script>

<template>
  <slot :today="today" :problem="problem" :retrying="retrying" :retry="retry" />
</template>
