<script setup lang="ts">
definePageMeta({ permission: 'policies:create' })
useSeoMeta({ title: 'New policy' })

const router = useRouter()
</script>

<template>
  <PageShell id="policy-new" title="New policy">
    <template #actions>
      <UButton
        label="All policies"
        to="/policies"
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
      />
    </template>

    <div class="w-full lg:max-w-3xl mx-auto">
      <UPageCard variant="subtle">
        <PolicyForm @saved="(policy) => router.push(`/policies/${policy.id}`)" />
      </UPageCard>
    </div>
  </PageShell>
</template>
