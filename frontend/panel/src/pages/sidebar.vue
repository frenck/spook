<script setup lang="ts">
definePage({
  redirect: (to) => ({
    path: "/settings",
    query: { ...to.query, section: "sidebar" },
    hash: to.hash,
  }),
});
</script>
