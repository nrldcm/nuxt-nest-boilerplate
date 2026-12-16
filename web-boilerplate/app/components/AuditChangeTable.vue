<script setup lang="ts">
import type { AuditTrailChangeField } from '#shared/types/api'

defineProps<{
  changes: readonly AuditTrailChangeField[]
  /** Said to screen reader users before the rows, for example "Changes to Maria Santos's account". */
  label: string
}>()
</script>

<template>
  <div class="overflow-x-auto rounded-md ring ring-default">
    <table class="w-full table-fixed border-collapse text-left text-xs sm:text-sm">
      <caption class="sr-only">
        {{ label }}
      </caption>
      <thead class="bg-elevated/50 text-muted">
        <tr>
          <th scope="col" class="w-[30%] px-2 py-1.5 font-medium sm:px-3">
            What changed
          </th>
          <th scope="col" class="w-[35%] px-2 py-1.5 font-medium sm:px-3">
            Before
          </th>
          <th scope="col" class="w-[35%] px-2 py-1.5 font-medium sm:px-3">
            After
          </th>
        </tr>
      </thead>
      <tbody class="divide-y divide-default">
        <tr v-for="change in changes" :key="change.field">
          <th scope="row" class="px-2 py-1.5 align-top font-medium text-highlighted break-words sm:px-3">
            {{ change.label }}
          </th>
          <template v-if="change.secret">
            <td colspan="2" class="px-2 py-1.5 align-top text-muted sm:px-3">
              Changed. The value is never shown.
            </td>
          </template>
          <template v-else>
            <td class="px-2 py-1.5 align-top break-words sm:px-3">
              <span v-if="change.from !== null" class="text-muted line-through">{{ change.from }}</span>
              <span v-else class="text-dimmed italic">Not set</span>
            </td>
            <td class="px-2 py-1.5 align-top break-words sm:px-3">
              <span v-if="change.to !== null" class="rounded bg-success/10 px-1 py-0.5 font-medium text-success">{{ change.to }}</span>
              <span v-else class="text-dimmed italic">Not set</span>
            </td>
          </template>
        </tr>
      </tbody>
    </table>
  </div>
</template>
