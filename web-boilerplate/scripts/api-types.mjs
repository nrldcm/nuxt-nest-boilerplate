import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

if (existsSync('.env')) process.loadEnvFile('.env')

const base = (process.env.NUXT_API_BASE_URL || 'http://localhost:3000').replace(/\/+$/, '')
const spec = process.env.API_SPEC_URL || `${base}/docs/openapi.json`
const output = 'shared/api/schema.d.ts'

console.log(`Generating ${output} from ${spec}`)
const result = spawnSync('npx', ['openapi-typescript', spec, '-o', output], { stdio: 'inherit', shell: true })
process.exit(result.status ?? 1)
