import { getRuntime } from '../../utils/runtime'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const { publicJwk } = await getRuntime().rpcKeys.getCurrent()
  return { key: publicJwk }
})
