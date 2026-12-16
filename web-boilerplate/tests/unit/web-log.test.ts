import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebLog, webLogOptions } from '../../server/utils/log-file'
import { createRedactor } from '../../server/utils/log-redaction'
import { parseEnv } from '../../server/utils/env'

const NOON = Date.UTC(2030, 0, 10, 12, 0, 0)
let root: string
let dir: string
let log: WebLog

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'web-log-'))
  dir = join(root, 'logs')
  log = new WebLog(
    { dir, app: 'web', timeZone: 'Asia/Manila', maxFileBytes: 1_000_000, retentionDays: 14, maxTotalBytes: 0, now: () => NOON, flushIntervalMs: 60_000, warn: () => undefined },
    createRedactor({ secrets: [] })
  )
})

afterEach(() => {
  log.writer.closeSync()
  rmSync(root, { recursive: true, force: true })
})

const rows = async (name: string) => {
  await log.writer.flush()
  return readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean)
}

describe('WebLog', () => {
  it('writes an error as one JSON line to web-DATE.1.log and web-error-DATE.1.log, with the stack', async () => {
    log.record('error', 'rpc', 'users.list failed', { error: new Error('boom'), op: 'users.list', requestId: 'req-12345678' })
    const [line] = await rows('web-2030-01-10.1.log')
    expect(JSON.parse(line!)).toMatchObject({ time: '2030-01-10T12:00:00.000Z', level: 'error', context: 'rpc', requestId: 'req-12345678', message: 'users.list failed', op: 'users.list', errorName: 'Error' })
    expect(JSON.parse(line!).stack).toContain('boom')
    expect(await rows('web-error-2030-01-10.1.log')).toEqual([line])
  })

  it('keeps info lines out of the error file', async () => {
    log.record('info', 'boot', 'started')
    await log.writer.flush()
    expect(readdirSync(dir).filter(name => name.startsWith('web-error'))).toEqual([])
  })

  it('removes secrets and keeps a value with line breaks on one line', async () => {
    log.record('error', 'x', 'bad\nFAKE {"level":"fatal"} password=hunter2 Bearer abcdefghij1234', {
      error: new Error('token=abc123def456'),
      password: 'hunter2',
      cookie: 'sid=1',
      body: { a: 1 }
    })
    const text = (await rows('web-2030-01-10.1.log')).join('\n') + '\n'
    expect(text.split('\n')).toHaveLength(2)
    expect(text).not.toMatch(/hunter2|abc123def456|abcdefghij1234|sid=1/)
    expect(JSON.parse(text.split('\n')[0]!).level).toBe('error')
  })
})

describe('web log settings', () => {
  const valid = { apiBaseUrl: 'http://localhost:3000', sessionPassword: 'x'.repeat(40) }

  it('has defaults and turns into writer options', () => {
    const env = parseEnv(valid, false)
    expect(env).toMatchObject({ logFileMaxMb: 10, logFileRetentionDays: 14, logFileMaxTotalMb: 500, logTimeZone: 'Asia/Manila' })
    expect(env.logFileEnabled).toBeUndefined()
    expect(webLogOptions(env)).toMatchObject({ app: 'web', maxFileBytes: 10 * 1024 * 1024, maxTotalBytes: 500 * 1024 * 1024, retentionDays: 14, timeZone: 'Asia/Manila' })
  })

  it('reads the settings and refuses nonsense', () => {
    const env = parseEnv({ ...valid, logFileEnabled: 'false', logFileMaxMb: '0.5', logDir: 'somewhere' }, false)
    expect(env).toMatchObject({ logFileEnabled: false, logFileMaxMb: 0.5, logDir: 'somewhere' })
    expect(() => parseEnv({ ...valid, logFileMaxMb: '0' }, false)).toThrow('NUXT_LOG_FILE_MAX_MB')
  })
})
