import type { OpParsed } from '../../shared/rpc/contract'
import type { ActivityOpOutputs, activityOpSchemas } from '../../shared/rpc/system-activities'
import type { OpContext } from './context'

const ACTIVITIES = '/api/v1/system/activities'

type ActivityName = keyof typeof activityOpSchemas
export type ActivityHandlers = { [K in ActivityName]: (ctx: OpContext, input: OpParsed<K>) => Promise<ActivityOpOutputs[K]> }

export const activityHandlers: ActivityHandlers = {
  'system.activities': (ctx, input) => ctx.api({ method: 'GET', path: ACTIVITIES, query: input }),
  'system.activity': (ctx, input) => ctx.api({ method: 'GET', path: `${ACTIVITIES}/${input.id}` }),
  'system.activityPreview': (ctx, input) => ctx.api({ method: 'POST', path: `${ACTIVITIES}/preview`, body: input }),
  'system.activityCreate': (ctx, input) => ctx.api({ method: 'POST', path: ACTIVITIES, body: input, stepUp: 'sensitive' }),
  'system.activityUpdate': (ctx, input) => {
    const { id, ...changes } = input
    return ctx.api({ method: 'PATCH', path: `${ACTIVITIES}/${id}`, body: changes, stepUp: 'sensitive' })
  },
  'system.activityCancel': (ctx, input) => ctx.api({ method: 'POST', path: `${ACTIVITIES}/${input.id}/cancel`, body: { reason: input.reason }, stepUp: 'sensitive' }),
  'system.activityApprove': (ctx, input) => ctx.api({ method: 'POST', path: `${ACTIVITIES}/${input.id}/approve`, stepUp: 'sensitive' })
}
