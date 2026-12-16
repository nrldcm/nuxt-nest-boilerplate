<script setup lang="ts">
const rpc = useRpc()
const route = useRoute()
const inapp = useInAppAuthenticator()

const open = ref(false)
const code = ref('')
const periodSeconds = ref(30)
const expiresAt = ref(0)
const now = ref(Date.now())
const loading = ref(false)
const problem = ref('')
const copied = ref(false)

let ticker: ReturnType<typeof setInterval> | undefined
let copiedTimer: ReturnType<typeof setTimeout> | undefined
// Every fetch gets a number; an answer that arrives after the popover closed (or after a newer fetch) is dropped.
let turn = 0

const left = computed(() => codeSecondsLeft(expiresAt.value, now.value))
const percent = computed(() => remainingPercent(left.value, periodSeconds.value))
const grouped = computed(() => groupCode(code.value))
const spoken = computed(() => spokenCode(code.value))
const urgent = computed(() => code.value !== '' && left.value <= 5)

function clear() {
  turn += 1
  code.value = ''
  problem.value = ''
  expiresAt.value = 0
  loading.value = false
  copied.value = false
  if (ticker) clearInterval(ticker)
  ticker = undefined
}

async function fetchCode() {
  const mine = ++turn
  loading.value = true
  problem.value = ''
  try {
    const result = await rpc.call('auth.inappCode')
    if (mine !== turn || !open.value) return
    code.value = result.code
    periodSeconds.value = result.periodSeconds
    now.value = Date.now()
    expiresAt.value = now.value + result.expiresInSeconds * 1000
  } catch (error) {
    if (mine !== turn || !open.value) return
    const info = describeError(error)
    code.value = ''
    if (info.errorCode === 'inapp_off') {
      // Switched off on another device: the icon goes away.
      inapp.set(false)
      open.value = false
      return
    }
    problem.value = info.errorCode === 'inapp_not_allowed'
      ? 'This device cannot show a code yet. Sign in here with a verification code first.'
      : info.errorCode === 'feature_disabled'
        ? 'The authenticator is switched off for now.'
        : 'We could not get your code.'
  } finally {
    if (mine === turn) loading.value = false
  }
}

function tick() {
  now.value = Date.now()
  // A new code every step: ask again the moment the shown one runs out.
  if (code.value && !loading.value && now.value >= expiresAt.value) void fetchCode()
}

watch(open, (value) => {
  if (value) {
    now.value = Date.now()
    void fetchCode()
    ticker = setInterval(tick, 1000)
  } else {
    clear()
  }
})

watch(() => route.fullPath, () => {
  open.value = false
})

async function copy() {
  if (!code.value) return
  try {
    await navigator.clipboard?.writeText(code.value)
    copied.value = true
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => (copied.value = false), 2000)
  } catch {
    // Copying is a convenience; the digits stay on screen.
  }
}

onBeforeUnmount(() => {
  clear()
  if (copiedTimer) clearTimeout(copiedTimer)
})
</script>

<template>
  <UPopover v-model:open="open" :content="{ align: 'end', sideOffset: 8 }" :ui="{ content: 'w-[20rem] max-w-[calc(100vw-1rem)]' }">
    <UTooltip text="Authenticator" :disabled="open">
      <UButton
        icon="i-lucide-shield-ellipsis"
        color="neutral"
        variant="ghost"
        square
        aria-label="Authenticator"
        :aria-expanded="open"
        aria-haspopup="dialog"
        data-testid="inapp-button"
      />
    </UTooltip>

    <template #content>
      <div class="flex flex-col gap-3 p-4" data-testid="inapp-popover">
        <p class="text-sm font-medium text-highlighted">
          Your verification code
        </p>

        <div v-if="problem" class="flex flex-col gap-2">
          <p class="text-sm text-muted" role="alert">
            {{ problem }}
          </p>
          <UButton
            label="Try again"
            color="neutral"
            variant="outline"
            size="sm"
            class="w-fit"
            :loading="loading"
            @click="fetchCode"
          />
        </div>

        <template v-else>
          <div class="flex items-center justify-between gap-3">
            <p
              class="min-h-10 min-w-0 font-mono text-3xl font-semibold tracking-wider tabular-nums text-highlighted sm:text-4xl"
              data-testid="inapp-code"
            >
              <template v-if="code">
                <span aria-hidden="true">{{ grouped }}</span>
                <span class="sr-only">Code: {{ spoken }}</span>
              </template>
              <span v-else class="text-muted" aria-hidden="true">--- ---</span>
              <span v-if="!code" class="sr-only">Getting your code</span>
            </p>
            <UButton
              :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
              :aria-label="copied ? 'Code copied' : 'Copy code'"
              color="neutral"
              variant="outline"
              square
              :disabled="!code"
              @click="copy"
            />
          </div>

          <div class="flex flex-col gap-1" aria-hidden="true">
            <div class="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
              <div
                class="h-full rounded-full motion-safe:transition-[width] motion-safe:duration-1000 motion-safe:ease-linear"
                :class="urgent ? 'bg-warning' : 'bg-primary'"
                :style="{ width: `${code ? percent : 0}%` }"
                data-testid="inapp-bar"
              />
            </div>
            <p class="text-xs text-muted tabular-nums" data-testid="inapp-left">
              <template v-if="code">
                Changes in {{ left }}s
              </template>
              <template v-else>
                &nbsp;
              </template>
            </p>
          </div>
          <p class="sr-only">
            The code changes every {{ periodSeconds }} seconds.
          </p>
        </template>

        <p class="text-xs text-muted">
          Type it wherever you are asked to confirm it is you: a sign-in or an important change on another device or browser, or an app connected to your account. Never share it.
        </p>
      </div>
    </template>
  </UPopover>
</template>
