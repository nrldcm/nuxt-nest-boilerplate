<script setup lang="ts">
import type { AttributeDefinition } from '#shared/types/api'

const { catalog, loading } = useRuleCatalog()
const open = ref(false)

const sections = computed(() => {
  if (!catalog.value) return []
  const list: { title: string, prefix: string, items: AttributeDefinition[] }[] = [
    { title: 'Subject (the signed-in user)', prefix: 'subject.', items: catalog.value.subject },
    { title: 'Environment', prefix: 'env.', items: catalog.value.environment }
  ]
  for (const [resource, items] of Object.entries(catalog.value.resources)) {
    list.push({ title: `Resource: ${resource}`, prefix: 'resource.', items })
  }
  return list
})
</script>

<template>
  <UCollapsible v-model:open="open">
    <UButton
      :label="open ? 'Hide attribute reference' : 'Show attribute reference'"
      icon="i-lucide-book-open"
      color="neutral"
      variant="ghost"
      size="sm"
    />
    <template #content>
      <div class="mt-2 rounded-lg border border-default p-3 flex flex-col gap-3 text-xs">
        <p v-if="loading" class="text-muted">
          Loading...
        </p>
        <p v-else-if="!catalog" class="text-error">
          Could not load the attribute catalog.
        </p>
        <template v-else>
          <p>
            <span class="text-muted">Operators:</span>
            <code class="font-mono ml-1">{{ catalog.operators.join(' ') }}</code>
          </p>
          <div v-for="section in sections" :key="section.title">
            <p class="font-medium text-highlighted mb-1">
              {{ section.title }}
            </p>
            <ul class="grid sm:grid-cols-2 gap-x-4 gap-y-1">
              <li v-for="attr in section.items" :key="attr.name">
                <code class="font-mono">{{ section.prefix }}{{ attr.name }}</code>
                <span class="text-muted"> {{ attr.type }}{{ attr.enum ? ` (${attr.enum.join('|')})` : '' }}</span>
              </li>
            </ul>
          </div>
        </template>
      </div>
    </template>
  </UCollapsible>
</template>
