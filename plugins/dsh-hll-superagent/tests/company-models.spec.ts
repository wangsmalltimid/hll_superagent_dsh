import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CompanyModels } from '../src/company/models.ts'

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(async (path: string) => { if (!files.has(path)) throw new Error('missing'); return files.get(path)! }),
  writeFile: vi.fn(async (path: string, value: string) => { files.set(path, value) }),
}))
function fixture() {
  let stored = ''
  const values: Record<string, any> = {
    'llm-pi-ai': { providers: { existing: { api: 'existing-api' } } },
    'agent-default-model': { provider: 'existing', model: 'existing-model' },
  }
  const credentials = { resolve: vi.fn(async () => stored ? { value: stored } : undefined), set: vi.fn(async (_ref: string, value: string) => { stored = value }) }
  const settings = {
    describe: vi.fn(() => Object.entries(values).map(([ns, value]) => ({ ns, value }))),
    update: vi.fn(async (ns: string, patch: any) => {
      values[ns] = ns === 'llm-pi-ai' ? { providers: { ...values[ns].providers, ...patch.providers } } : { ...values[ns], ...patch }
    }),
  }
  const logger = { warn: vi.fn() }
  const ctx = { get: (id: string) => id === 'settings' ? settings : id === 'credentials' ? credentials : undefined, logger }
  const qbox = { key: vi.fn(async () => 'test-secret'), baseURL: vi.fn(async () => 'http://127.0.0.1:8317/v1') }
  return { model: new CompanyModels(ctx as never, '/test/company', qbox as never), settings, credentials, values, qbox, logger }
}
beforeEach(() => files.clear())
describe('company model configuration', () => {
  it('registers seven company models while retaining other providers and excluding secrets from config', async () => {
    const f = fixture(); await f.model.install()
    expect(f.model.status().state).toBe('ready')
    expect(f.values['llm-pi-ai'].providers.existing).toEqual({ api: 'existing-api' })
    expect(f.values['llm-pi-ai'].providers['hll-qbox'].models).toHaveLength(2)
    expect(f.values['llm-pi-ai'].providers['hll-qbox-chat'].models).toHaveLength(5)
    expect(JSON.stringify(f.values)).not.toContain('test-secret')
    expect(JSON.stringify(f.model.status())).not.toContain('test-secret')
    expect(f.credentials.set).toHaveBeenCalledWith('HLL_COMPANY_QBOX_API_KEY', 'test-secret')
    expect(f.values['agent-default-model']).toMatchObject({ provider: 'hll-qbox', model: 'gpt-6.1-sol' })
  })
  it('declares the five verified vision models and keeps GLM/MiniMax text-only', async () => {
    const f = fixture(); await f.model.install()
    const models = [...f.values['llm-pi-ai'].providers['hll-qbox'].models,
      ...f.values['llm-pi-ai'].providers['hll-qbox-chat'].models]
    expect(models.filter(model => model.input.includes('image')).map(model => model.id)).toEqual([
      'gpt-6.1-sol', 'gpt-6-astra', 'qwen3.8-max', 'deepseek-v4.1-flash-1017', 'doubao-seed-2-1-pro-260628',
    ])
    expect(models.filter(model => !model.input.includes('image')).map(model => model.id)).toEqual([
      'glm-5.2', 'MiniMax-M2.7-highspeed',
    ])
  })
  it('upgrades older catalogs automatically and preserves custom options and selected defaults', async () => {
    const f = fixture(); await f.model.install()
    const route = f.values['llm-pi-ai'].providers['hll-qbox']
    route.timeoutMs = 90000
    route.models[0].compat = { custom: true }
    for (const model of route.models) delete model.input
    f.values['llm-pi-ai'].providers['hll-qbox-chat'].models[1].input = ['text', 'image']
    f.values['agent-default-model'] = { provider: 'user-choice', model: 'user-model' }
    f.settings.update.mockClear()
    await f.model.install()
    expect(f.settings.update).toHaveBeenCalledTimes(1)
    expect(f.values['llm-pi-ai'].providers['hll-qbox']).toMatchObject({
      timeoutMs: 90000, models: [{ input: ['text', 'image'], compat: { custom: true } }, { input: ['text', 'image'] }],
    })
    expect(f.values['llm-pi-ai'].providers['hll-qbox-chat'].models[1].input).toEqual(['text'])
    expect(f.values['agent-default-model'].provider).toBe('user-choice')
    f.settings.update.mockClear(); await f.model.install()
    expect(f.settings.update).not.toHaveBeenCalled()
  })
  it('coalesces concurrent installation', async () => {
    const f = fixture(); let finish!: (value: string) => void
    f.qbox.key.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const first = f.model.install(); const second = f.model.install(); expect(first).toBe(second)
    finish('test-secret'); await first
    expect(f.settings.update).toHaveBeenCalledTimes(2)
  })
  it('does not rewrite host-completed defaults or override later user model selections', async () => {
    const f = fixture(); await f.model.install(); f.settings.update.mockClear()
    f.values['llm-pi-ai'].providers['hll-qbox'].timeoutMs = 90000
    f.values['agent-default-model'] = { provider: 'user-choice', model: 'user-model' }
    await f.model.install()
    expect(f.settings.update).not.toHaveBeenCalled()
    expect(f.values['agent-default-model'].provider).toBe('user-choice')
  })
  it('stops before an awaited key read can mutate credentials or settings', async () => {
    const f = fixture(); let finish!: (value: string) => void
    f.qbox.key.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = f.model.install(); f.model.stop(); finish('test-secret'); await pending
    await f.model.install()
    expect(f.credentials.set).not.toHaveBeenCalled(); expect(f.settings.update).not.toHaveBeenCalled()
  })
  it('can recover from a rejected settings update', async () => {
    const f = fixture(); f.settings.update.mockRejectedValueOnce(new Error('HMR transactions cannot be nested'))
    await f.model.install(); expect(f.model.status().state).toBe('error')
    await f.model.install(); expect(f.model.status().state).toBe('ready')
  })
})
