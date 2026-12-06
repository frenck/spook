<script setup lang="ts">
definePage({
  redirect: (to) => ({
    path: "/settings",
    query: { ...to.query, section: "skipped" },
    hash: to.hash,
  }),
});
</script>
