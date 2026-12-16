<script setup lang="ts">
import { WHATS_NEW } from '~/data/whats-new'

useSeoMeta({ title: 'What’s new' })

const { label, markSeen } = useWhatsNew()

// Opening the page is what clears the "New" dot.
onMounted(markSeen)
</script>

<template>
  <PageShell id="whats-new" title="What’s new">
    <div class="mx-auto flex w-full flex-col gap-6 lg:max-w-3xl">
      <article
        v-for="release in WHATS_NEW"
        :key="release.version"
        :aria-labelledby="`release-${release.version}`"
        class="flex flex-col gap-6"
      >
        <header class="flex flex-col gap-1">
          <p class="flex flex-wrap items-center gap-2 text-xs text-muted">
            <UBadge
              :label="versionLabel(release.version)"
              color="primary"
              variant="subtle"
              size="sm"
            />
            <time :datetime="release.date">{{ releaseDate(release.date) }}</time>
            <UBadge
              v-if="versionLabel(release.version) === label"
              label="You are using this version"
              color="neutral"
              variant="outline"
              size="sm"
            />
          </p>
          <h2 :id="`release-${release.version}`" class="text-lg font-semibold text-highlighted">
            {{ release.title }}
          </h2>
          <p class="text-sm text-muted">
            {{ release.summary }}
          </p>
        </header>
        <section v-if="release.specs?.length" :aria-labelledby="`glance-${release.version}`" class="flex flex-col gap-3">
          <h3 :id="`glance-${release.version}`" class="text-xs font-medium tracking-wide text-muted uppercase">
            At a glance
          </h3>
          <dl class="divide-y divide-default rounded-lg ring ring-default">
            <div v-for="spec in release.specs" :key="spec.label" class="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:gap-4">
              <dt class="text-sm font-medium text-highlighted sm:w-52 sm:shrink-0">
                {{ spec.label }}
              </dt>
              <dd class="text-sm text-toned">
                {{ spec.value }}
              </dd>
            </div>
          </dl>
        </section>
        <section
          v-for="section in release.sections"
          :key="section.title"
          :aria-labelledby="`section-${release.version}-${section.title}`"
          class="flex flex-col gap-3"
        >
          <h3 :id="`section-${release.version}-${section.title}`" class="text-xs font-medium tracking-wide text-muted uppercase">
            {{ section.title }}
          </h3>
          <ul class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <li v-for="item in section.items" :key="item.title" class="flex gap-3 rounded-lg p-4 ring ring-default">
              <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-elevated text-muted">
                <UIcon :name="item.icon" class="size-5" aria-hidden="true" />
              </span>
              <div class="min-w-0">
                <h4 class="text-sm font-medium text-highlighted">
                  {{ item.title }}
                </h4>
                <p class="mt-1 text-sm text-toned">
                  {{ item.text }}
                </p>
              </div>
            </li>
          </ul>
        </section>
      </article>
    </div>
  </PageShell>
</template>
