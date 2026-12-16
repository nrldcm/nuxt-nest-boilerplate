<script setup lang="ts">
import { approvalAnnouncement, approvalBlockNote, approvalDescription, approvalTitle, approvalWhat, formatCode, secondsLeft } from '~/utils/approval-prompt'

const rpc = useRpc()
const toast = useToast()
const { current, answered, offset, live, position, show } = useApprovalPrompt()

const picked = ref<number | null>(null)
const busy = ref<'approve' | 'deny' | 'block' | null>(null)
const problem = ref('')
const nowMs = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | undefined

const open = computed(() => current.value !== null)
const left = computed(() => current.value ? secondsLeft(current.value, offset.value, nowMs.value) : 0)
const place = computed(() => current.value?.location?.label ?? 'Not known')

// A new request starts with nothing picked, so a tap on the last one cannot carry over.
watch(() => current.value?.id, () => {
  picked.value = null
  problem.value = ''
})

onMounted(() => {
  ticker = setInterval(() => {
    nowMs.value = Date.now()
  }, 1000)
})
onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker)
})

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

async function answer(action: 'approve' | 'deny' | 'block') {
  const item = current.value
  if (!item || busy.value) return
  if (action === 'approve' && picked.value === null) return
  busy.value = action
  problem.value = ''
  try {
    if (action === 'approve') await rpc.call('approvals.approve', { id: item.id, number: picked.value! })
    else if (action === 'deny') await rpc.call('approvals.deny', { id: item.id })
    else await rpc.call('approvals.block', { id: item.id })
    answered(item.id)
  } catch (error) {
    const info = describeError(error)
    if (info.errorCode === 'approval_closed') {
      answered(item.id)
    } else if (info.errorCode === 'approval_number_mismatch') {
      // The request is over, so the window closes: the answer has to stay on screen some other way.
      toast.add({ title: item.kind === 'step_up' ? 'The request was denied' : 'The sign-in was denied', description: info.message, color: 'warning', icon: 'i-lucide-circle-alert', duration: 10_000 })
      answered(item.id)
    } else {
      problem.value = info.message
    }
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <UModal
    :open="open"
    :title="approvalTitle(current)"
    :description="approvalDescription(current)"
    :dismissible="false"
    :close="false"
    :ui="{ overlay: 'z-70', content: 'z-70 sm:max-w-md' }"
  >
    <template #body>
      <div v-if="current" class="flex flex-col gap-4" data-testid="approval-prompt">
        <div v-if="live.length > 1" class="flex items-center justify-between gap-2 rounded-md bg-warning/10 px-3 py-2 text-sm" data-testid="approval-queue">
          <span class="font-medium text-highlighted">Request {{ position + 1 }} of {{ live.length }}. Answer each one separately.</span>
          <span class="flex gap-1">
            <UButton
              icon="i-lucide-chevron-left"
              color="neutral"
              variant="ghost"
              size="xs"
              aria-label="Previous request"
              :disabled="position <= 0 || busy !== null"
              @click="show(-1)"
            />
            <UButton
              icon="i-lucide-chevron-right"
              color="neutral"
              variant="ghost"
              size="xs"
              aria-label="Next request"
              :disabled="position >= live.length - 1 || busy !== null"
              @click="show(1)"
            />
          </span>
        </div>
        <p class="sr-only" role="status" aria-live="assertive">
          {{ approvalAnnouncement(current) }}
        </p>

        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-elevated/60 p-3 text-sm">
          <template v-if="current.kind === 'step_up'">
            <dt class="text-muted">
              Wants to
            </dt>
            <dd class="font-medium text-highlighted" data-testid="approval-what">
              {{ approvalWhat(current) }}
            </dd>
          </template>
          <dt class="text-muted">
            Browser
          </dt>
          <dd class="text-highlighted">
            {{ current.device.browser }}
          </dd>
          <dt class="text-muted">
            System
          </dt>
          <dd class="text-highlighted">
            {{ current.device.os }}
          </dd>
          <dt class="text-muted">
            Place
          </dt>
          <dd class="text-highlighted">
            {{ place }}
          </dd>
          <dt class="text-muted">
            Address
          </dt>
          <dd class="text-highlighted">
            {{ current.ip ?? 'Not known' }}
          </dd>
          <dt class="text-muted">
            Asked
          </dt>
          <dd class="text-highlighted">
            <time :datetime="current.createdAt">{{ new Date(current.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }}</time>
            <span class="text-muted"> · {{ clock(left) }} left</span>
          </dd>
        </dl>

        <fieldset class="flex flex-col gap-2" :disabled="busy !== null">
          <legend class="text-sm font-medium text-highlighted">
            {{ current.kind === 'step_up' ? 'Which number does the other device show?' : 'Which number does the new device show?' }}
          </legend>
          <div class="grid grid-cols-3 gap-2">
            <label
              v-for="choice in current.choices"
              :key="choice"
              class="flex cursor-pointer items-center justify-center rounded-md p-3 text-2xl font-semibold tabular-nums ring ring-accented transition hover:bg-elevated has-[:checked]:bg-primary/10 has-[:checked]:ring-2 has-[:checked]:ring-primary has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary"
            >
              <input
                v-model="picked"
                type="radio"
                name="approval-number"
                class="sr-only"
                :value="choice"
              >
              {{ choice }}
            </label>
          </div>
        </fieldset>

        <p class="text-sm text-muted">
          Can't reach each other in time? Type this code on {{ current.kind === 'step_up' ? 'the other device' : 'the sign-in screen' }} instead:
          <code class="ml-1 rounded bg-elevated px-1.5 py-0.5 font-mono text-base font-semibold tracking-widest text-highlighted" data-testid="approval-code">{{ formatCode(current.code) }}</code>
        </p>

        <UAlert
          v-if="problem"
          color="error"
          variant="subtle"
          icon="i-lucide-circle-x"
          :description="problem"
          role="alert"
        />
      </div>
    </template>
    <template #footer>
      <div v-if="current" class="flex w-full flex-col gap-2">
        <div class="flex flex-wrap gap-2">
          <UButton
            label="Approve"
            icon="i-lucide-check"
            :loading="busy === 'approve'"
            :disabled="picked === null || busy !== null"
            data-testid="approval-approve"
            @click="answer('approve')"
          />
          <UButton
            label="Deny"
            icon="i-lucide-x"
            color="neutral"
            variant="outline"
            :loading="busy === 'deny'"
            :disabled="busy !== null"
            data-testid="approval-deny"
            @click="answer('deny')"
          />
          <UButton
            label="Block device"
            icon="i-lucide-ban"
            color="error"
            variant="outline"
            :loading="busy === 'block'"
            :disabled="busy !== null"
            data-testid="approval-block"
            @click="answer('block')"
          />
        </div>
        <p class="text-xs text-muted" data-testid="approval-block-note">
          {{ approvalBlockNote(current) }}
        </p>
      </div>
    </template>
  </UModal>
</template>
