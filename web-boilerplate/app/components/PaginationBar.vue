<script setup lang="ts">
const props = defineProps<{
  page: number
  limit: number
  total: number
}>()

const emit = defineEmits<{
  'update:page': [page: number]
}>()

const range = computed(() => {
  if (props.total === 0) return '0 results'
  const from = (props.page - 1) * props.limit + 1
  const to = Math.min(props.page * props.limit, props.total)
  return `${from}-${to} of ${formatNumber(props.total)}`
})
</script>

<template>
  <div class="flex items-center justify-between gap-3 border-t border-default pt-4 mt-auto">
    <div class="text-sm text-muted">
      {{ range }}
    </div>

    <UPagination
      :page="page"
      :items-per-page="limit"
      :total="total"
      @update:page="(p: number) => emit('update:page', p)"
    />
  </div>
</template>
