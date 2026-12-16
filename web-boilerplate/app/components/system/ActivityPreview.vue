<script setup lang="ts">
import { activityProblem, formatInZone, isPlanProblem } from '~/utils/system-activities'
import type { ActivityPreview } from '#shared/types/schedule'
import type { ActivityBody } from '~/utils/system-activities'

const props = defineProps<{
  /** What would be saved. Null while the form is not complete. */
  body: ActivityBody | null
  /** Why there is nothing to show yet, in plain words. */
  waiting: string
  timezone: string
}>()

const rpc = useRpc()

type Channel = 'inApp' | 'email' | 'sms'

const preview = ref<ActivityPreview | null>(null)
const loading = ref(false)
const problem = ref('')
const channel = ref<Channel>('inApp')
let latest = 0

const key = computed(() => props.body ? JSON.stringify(props.body) : '')

const channels = computed(() => {
  const list: { label: string, value: Channel }[] = [{ label: 'In the app', value: 'inApp' }]
  if (preview.value?.notices.some(notice => notice.channels.email)) list.push({ label: 'Email', value: 'email' })
  if (preview.value?.notices.some(notice => notice.channels.sms)) list.push({ label: 'Text message', value: 'sms' })
  return list
})

watch(channels, (list) => {
  if (!list.some(entry => entry.value === channel.value)) channel.value = 'inApp'
})

async function load(body: ActivityBody) {
  const turn = ++latest
  loading.value = true
  problem.value = ''
  try {
    const result = await rpc.call('system.activityPreview', body)
    if (turn !== latest) return
    preview.value = result
  } catch (error) {
    if (turn !== latest) return
    preview.value = null
    const info = describeError(error)
    problem.value = isPlanProblem(info) ? activityProblem(info) : 'We could not show the preview. Check your connection; you can still save.'
  } finally {
    if (turn === latest) loading.value = false
  }
}

const refresh = useDebounceFn((body: ActivityBody) => load(body), 600)

watch(key, () => {
  if (!props.body) {
    latest += 1
    loading.value = false
    preview.value = null
    problem.value = ''
    return
  }
  loading.value = true
  void refresh(props.body)
}, { immediate: true })

const KIND: Record<ActivityPreview['notices'][number]['kind'], string> = {
  scheduled: 'When it is planned',
  reminder: 'Reminder',
  start: 'When it starts',
  end: 'When it ends',
  moved: 'If the time changes',
  cancelled: 'If it is cancelled'
}

function when(value: string | null): string {
  return value ? `Sent ${formatInZone(value, props.timezone)}` : 'Sent right at that moment'
}
</script>

<template>
  <section aria-labelledby="preview-title" class="flex flex-col gap-3" data-testid="activity-preview">
    <div>
      <h2 id="preview-title" class="text-sm font-semibold text-highlighted">
        What people will see
      </h2>
      <p class="text-xs text-muted">
        Exactly as it is sent. Nothing is sent until you save.
      </p>
    </div>

    <p v-if="!body" class="rounded-lg border border-dashed border-accented p-4 text-sm text-muted" data-testid="preview-waiting">
      {{ waiting }}
    </p>

    <template v-else>
      <div
        v-if="loading && !preview"
        aria-hidden="true"
        class="flex flex-col gap-2"
        data-testid="preview-loading"
      >
        <SkeletonBlock class="h-10 w-full" />
        <SkeletonBlock class="h-24 w-full" />
        <SkeletonBlock class="h-24 w-full" />
      </div>

      <UAlert
        v-else-if="problem"
        color="error"
        variant="subtle"
        icon="i-lucide-circle-x"
        :description="problem"
        role="alert"
        data-testid="preview-problem"
      />

      <div
        v-else-if="preview"
        class="flex flex-col gap-4 transition-opacity"
        :class="loading ? 'opacity-60' : ''"
        :aria-busy="loading"
      >
        <div class="flex flex-col gap-1">
          <p class="text-xs font-medium text-muted">
            The bar at the top of every page
          </p>
          <div class="flex items-start gap-3 rounded-lg bg-info/10 px-3 py-2 text-sm text-highlighted" data-testid="preview-banner">
            <UIcon name="i-lucide-megaphone" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p class="min-w-0">
              <span class="font-medium">{{ preview.banner.title }}.</span> {{ preview.banner.message }}
            </p>
          </div>
        </div>

        <div class="flex flex-col gap-2">
          <p class="text-xs font-medium text-muted">
            The messages people get
          </p>
          <div
            v-if="channels.length > 1"
            role="group"
            aria-label="Which message"
            class="flex flex-wrap gap-1"
          >
            <UButton
              v-for="entry in channels"
              :key="entry.value"
              :label="entry.label"
              size="xs"
              color="neutral"
              :variant="channel === entry.value ? 'soft' : 'outline'"
              :aria-pressed="channel === entry.value"
              @click="channel = entry.value"
            />
          </div>
          <ul class="flex flex-col gap-2">
            <li
              v-for="(notice, index) in preview.notices"
              :key="`${notice.kind}-${index}`"
              class="flex flex-col gap-1 rounded-lg p-3 ring ring-default"
              data-testid="preview-notice"
            >
              <p class="text-xs text-muted">
                {{ KIND[notice.kind] }} · {{ when(notice.when) }}
              </p>
              <template v-if="channel === 'inApp'">
                <p class="flex items-center gap-1.5 text-sm font-medium text-highlighted">
                  <UIcon
                    :name="notice.channels.inApp.severity === 'warning' ? 'i-lucide-triangle-alert' : 'i-lucide-info'"
                    class="size-4 shrink-0"
                    :class="notice.channels.inApp.severity === 'warning' ? 'text-warning' : 'text-info'"
                    aria-hidden="true"
                  />
                  {{ notice.channels.inApp.title }}
                </p>
                <p class="text-sm text-toned">
                  {{ notice.channels.inApp.body }}
                </p>
              </template>
              <template v-else-if="channel === 'email' && notice.channels.email">
                <p class="text-sm font-medium text-highlighted">
                  <span class="sr-only">Subject: </span>{{ notice.channels.email.subject }}
                </p>
                <p class="whitespace-pre-line text-sm text-toned">
                  {{ notice.channels.email.text }}
                </p>
              </template>
              <p v-else-if="channel === 'sms' && notice.channels.sms" class="whitespace-pre-line text-sm text-toned">
                {{ notice.channels.sms }}
              </p>
            </li>
          </ul>
        </div>
      </div>
    </template>
  </section>
</template>
