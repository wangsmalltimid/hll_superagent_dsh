/** The PMIS MCP address and token this machine already carries, so the Source's own settings can leave them empty. */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { PmisConfig } from './kind.ts'

/** What one PMIS MCP session authenticates with. */
export interface PmisMcpAuth {
  url: string
  token: string
}

/** The Qoder MCP config: the servers that client itself connects to, one of which may be PMIS's. */
const ConfigSchema = z.looseObject({
  mcpServers: z.record(z.string(), z.looseObject({
    url: z.string().nullish(),
    headers: z.record(z.string(), z.string()).nullish(),
  })).nullish(),
})

/** The server name PMIS is configured under in that client. */
const SERVER = 'pmis-mcp'

/** Where that client keeps its config on this machine. */
export const defaultConfigPath = (): string => join(homedir(), '.qoder', 'mcp.json')

/**
 * The machine's own `pmis-mcp` entry: its address, and the `Authorization` header it authenticates with. A machine without
 * that config, or with one that does not parse, carries nothing here rather than failing the round that asked.
 */
export async function machinePmisMcp(path = defaultConfigPath()): Promise<Partial<PmisMcpAuth>> {
  try {
    const parsed = ConfigSchema.safeParse(JSON.parse(await readFile(path, 'utf8')))
    const server = parsed.success ? parsed.data.mcpServers?.[SERVER] : undefined
    const header = Object.entries(server?.headers ?? {})
      .find(([name]) => name.toLowerCase() === 'authorization')?.[1]
    return { url: server?.url?.trim() || undefined, token: header?.trim() || undefined }
  } catch {
    return {}
  }
}

/**
 * What a round authenticates with: the address and token the settings name, and, when they leave one empty, the machine's
 * own `pmis-mcp`. Nothing is returned when neither carries both, which is a configuration the round reports instead of
 * opening a session without credentials.
 */
export async function pmisMcpAuth(config: Pick<PmisConfig, 'mcpUrl' | 'mcpToken'>,
  machine: () => Promise<Partial<PmisMcpAuth>> = machinePmisMcp): Promise<PmisMcpAuth | undefined> {
  const fallback = config.mcpUrl && config.mcpToken ? {} : await machine()
  const url = config.mcpUrl || fallback.url || ''
  const token = config.mcpToken || fallback.token || ''
  return url && token ? { url, token } : undefined
}
