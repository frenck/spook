<script setup lang="ts">
definePage({
  redirect: (to) => ({
    path: "/settings",
    query: { ...to.query, section: "browser" },
    hash: to.hash,
  }),
});
</script>
