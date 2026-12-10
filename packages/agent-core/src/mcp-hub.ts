// @version 4.22.5

export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: unknown
}

export interface McpClientLike {
  listTools(): Promise<McpToolInfo[]>
  callTool(name: string, args: unknown): Promise<unknown>
  close?(): Promise<void>
}

export interface McpServerSnapshot {
  name: string
  tools: McpToolInfo[]
  connected: boolean
  lastError?: string
  updatedAt: number
}

/**
 * MCP Hub：多 server 命名空间（`server.tool`）+ 工具快照 + 断线状态。
 * 传输层由调用方注入（进程内 mock / stdio client / Electron），本类不绑定具体 SDK。
 */
export class McpHub {
  private readonly clients = new Map<string, McpClientLike>()
  private readonly snapshots = new Map<string, McpServerSnapshot>()

  async register(name: string, client: McpClientLike): Promise<McpServerSnapshot> {
    if (!/^[a-z][a-z0-9_-]*$/i.test(name)) throw new Error(`非法 MCP server 名：${name}`)
    if (this.clients.has(name)) throw new Error(`MCP server 重复注册：${name}`)
    this.clients.set(name, client)
    try {
      const tools = await client.listTools()
      const snapshot: McpServerSnapshot = { name, tools, connected: true, updatedAt: Date.now() }
      this.snapshots.set(name, snapshot)
      return snapshot
    } catch (error) {
      const snapshot: McpServerSnapshot = {
        name,
        tools: [],
        connected: false,
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: Date.now()
      }
      this.snapshots.set(name, snapshot)
      return snapshot
    }
  }

  servers(): McpServerSnapshot[] {
    return [...this.snapshots.values()]
  }

  /** 全部工具的快照名：`server.tool`。 */
  toolNames(): string[] {
    return this.servers().flatMap((server) => server.tools.map((tool) => `${server.name}.${tool.name}`))
  }

  async call(qualifiedName: string, args: unknown): Promise<unknown> {
    const index = qualifiedName.indexOf('.')
    if (index <= 0) throw new Error(`工具名必须为 server.tool：${qualifiedName}`)
    const server = qualifiedName.slice(0, index)
    const tool = qualifiedName.slice(index + 1)
    const client = this.clients.get(server)
    if (!client) throw new Error(`MCP server 未注册：${server}`)
    const snapshot = this.snapshots.get(server)
    if (!snapshot?.connected) throw new Error(`MCP server 断线：${server}`)
    try {
      return await client.callTool(tool, args)
    } catch (error) {
      snapshot.connected = false
      snapshot.lastError = error instanceof Error ? error.message : String(error)
      snapshot.updatedAt = Date.now()
      throw error
    }
  }

  async refresh(name: string): Promise<McpServerSnapshot> {
    const client = this.clients.get(name)
    if (!client) throw new Error(`MCP server 未注册：${name}`)
    try {
      const tools = await client.listTools()
      const snapshot: McpServerSnapshot = { name, tools, connected: true, updatedAt: Date.now() }
      this.snapshots.set(name, snapshot)
      return snapshot
    } catch (error) {
      const snapshot: McpServerSnapshot = {
        name,
        tools: [],
        connected: false,
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: Date.now()
      }
      this.snapshots.set(name, snapshot)
      return snapshot
    }
  }

  async close(): Promise<void> {
    for (const client of this.clients.values()) await client.close?.().catch(() => undefined)
    this.clients.clear()
    this.snapshots.clear()
  }
}
