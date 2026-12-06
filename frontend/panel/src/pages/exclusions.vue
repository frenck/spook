<script setup lang="ts">
/**
 * What Spook skips was a tab of its own, Exclusions. It is a part of
 * Settings now, and an old link or bookmark lands there.
 */
definePage({ redirect: { path: "/settings", query: { section: "skipped" } } });
</script>
