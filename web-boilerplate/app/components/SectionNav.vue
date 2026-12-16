<script setup lang="ts">
export interface SectionNavGroup {
  label: string
  items: { label: string, value: string, icon: string }[]
}

const props = defineProps<{
  groups: SectionNavGroup[]
  /** Names the menu for screen readers, for example "Settings sections". */
  label: string
}>()

const section = defineModel<string>({ required: true })

const selectItems = computed(() => props.groups.map(group => [{ type: 'label' as const, label: group.label }, ...group.items]))
</script>

<template>
  <nav :aria-label="label" class="hidden lg:sticky lg:top-4 lg:flex lg:w-52 lg:shrink-0 lg:flex-col lg:gap-5">
    <div v-for="group in groups" :key="group.label">
      <p class="mb-1 px-2.5 text-xs font-medium tracking-wide text-muted uppercase">
        {{ group.label }}
      </p>
      <ul class="flex flex-col gap-0.5">
        <li v-for="item in group.items" :key="item.value">
          <UButton
            :label="item.label"
            :icon="item.icon"
            color="neutral"
            :variant="section === item.value ? 'soft' : 'ghost'"
            :aria-current="section === item.value ? 'page' : undefined"
            block
            class="justify-start"
            :class="section === item.value ? 'font-semibold' : 'text-muted'"
            @click="section = item.value"
          />
        </li>
      </ul>
    </div>
  </nav>
  <USelect
    v-model="section"
    :items="selectItems"
    :aria-label="label"
    class="w-full lg:hidden"
  />
</template>
