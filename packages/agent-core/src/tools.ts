// @version 4.22.5

import type { JsonSchema, ToolContext, ToolDefinition, ToolResult } from './types.js'

export class ToolError extends Error {
  constructor(readonly code: 'unknown_tool' | 'invalid_params' | 'tool_failed' | 'duplicate_tool', message: string) {
    super(message)
    this.name = 'ToolError'
  }
}

function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 最小 JSON Schema 校验：type / properties / required / items / enum / additionalProperties。 */
export function validateJsonSchema(schema: JsonSchema, value: unknown, pathLabel = '$'): string[] {
  const errors: string[] = []
  if (schema.type) {
    const actual = typeOf(value)
    const expected = schema.type === 'integer' ? 'number' : schema.type
    if (actual !== expected || (schema.type === 'integer' && !Number.isInteger(value))) {
      errors.push(`${pathLabel} 应为 ${schema.type}，实际 ${actual}`)
      return errors
    }
  }
  if (schema.enum && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    errors.push(`${pathLabel} 不在枚举范围`)
  }
  if (schema.type === 'object' && value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of schema.required ?? []) {
      if (!(key in record)) errors.push(`${pathLabel}.${key} 必填`)
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (key in record) errors.push(...validateJsonSchema(child, record[key], `${pathLabel}.${key}`))
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(key in (schema.properties ?? {}))) errors.push(`${pathLabel}.${key} 不允许`)
      }
    }
  }
  if (schema.type === 'array' && Array.isArray(value) && schema.items) {
    value.forEach((item, index) => errors.push(...validateJsonSchema(schema.items!, item, `${pathLabel}[${index}]`)))
  }
  return errors
}

export function defineTool(definition: ToolDefinition): ToolDefinition {
  if (!definition.name.trim()) throw new ToolError('invalid_params', '工具名不能为空')
  return definition
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>()

  register(definition: ToolDefinition): void {
    if (this.tools.has(definition.name)) {
      throw new ToolError('duplicate_tool', `工具重复注册：${definition.name}`)
    }
    this.tools.set(definition.name, defineTool(definition))
  }

  has(name: string): boolean {
    return this.tools.has(name)
  }

  get(name: string): ToolDefinition {
    const tool = this.tools.get(name)
    if (!tool) throw new ToolError('unknown_tool', `未知工具：${name}`)
    return tool
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()]
  }

  /** 供 LLM 的工具清单（不含 handler）。 */
  specs(): Array<Pick<ToolDefinition, 'name' | 'description' | 'parameters'>> {
    return this.list().map(({ name, description, parameters }) => ({ name, description, parameters }))
  }

  async invoke(
    name: string,
    args: unknown,
    ctx: Omit<ToolContext, 'callId'> & { callId?: string }
  ): Promise<ToolResult> {
    const started = Date.now()
    const callId = ctx.callId ?? `call-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    try {
      const tool = this.get(name)
      const errors = validateJsonSchema(tool.parameters, args)
      if (errors.length > 0) {
        return { callId, name, ok: false, error: `invalid_params: ${errors.join('; ')}`, durationMs: Date.now() - started }
      }
      const output = await tool.handler(args, { runId: ctx.runId, signal: ctx.signal, callId })
      return { callId, name, ok: true, output, durationMs: Date.now() - started }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { callId, name, ok: false, error: message, durationMs: Date.now() - started }
    }
  }
}
