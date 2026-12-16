import type { StepUpContext } from '#shared/types/identity-spec'
import { parseStepUpAction, type StepUpAction } from '#shared/types/step-up-actions'

interface Waiter {
  resolve: () => void
  reject: (error: Error) => void
}

let waiters: Waiter[] = []
let queue: Promise<void> = Promise.resolve()

export class StepUpCancelled extends Error {
  constructor() {
    super('Verification cancelled')
    this.name = 'StepUpCancelled'
  }
}

export function useStepUp() {
  const state = useState('step-up', () => ({ open: false, context: 'sensitive' as StepUpContext, action: undefined as StepUpAction | undefined }))

  /** `op` is the operation that needs the check: the other device is told what it is for (only when it is a known one). */
  function request(context: StepUpContext, op?: string): Promise<void> {
    const turn = queue.then(() => new Promise<void>((resolve, reject) => {
      waiters = [{ resolve, reject }]
      state.value = { open: true, context, action: parseStepUpAction(op) }
    }))
    queue = turn.catch(() => undefined)
    return turn
  }

  function settle(error?: Error) {
    const pending = waiters
    waiters = []
    state.value = { ...state.value, open: false }
    for (const waiter of pending) {
      if (error) waiter.reject(error)
      else waiter.resolve()
    }
  }

  return {
    state,
    request,
    done: () => settle(),
    cancel: () => settle(new StepUpCancelled())
  }
}

export function isStepUpCancelled(error: unknown): boolean {
  return error instanceof StepUpCancelled
}
