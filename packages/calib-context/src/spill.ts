// @version 4.22.5

import fs from 'node:fs'
import path from 'node:path'
import { estimateTokens } from '@vt/calib-memory'

/**
 * v3 W6：工具结果 spill（dsh D4）。超 maxInlineTokens 的结果落 workDir/artifacts/，
 * 上下文只留头/尾预览 + 取回提示；同 (tool, argsHash) TTL 内复用（防重复查证，D8）。
 */
export interface SpillResult {
  artifactPath: string
  preview: string
  tokens: number
  reused: boolean
}

export class SpillStore {
  private readonly cache = new Map<string, { artifactPath: string; content: string; expires: number }>()

  constructor(
    private readonly workDir: string,
    private readonly ttlMs = 10 * 60 * 1000
  ) {}

  private key(tool: string, argsHash: string): string {
    return `${tool}:${argsHash}`
  }

  put(tool: string, argsHash: string, content: string): SpillResult {
    const key = this.key(tool, argsHash)
    const cached = this.cache.get(key)
    if (cached && cached.expires > Date.now()) {
      return {
        artifactPath: cached.artifactPath,
        preview: this.preview(cached.content),
        tokens: estimateTokens(cached.content),
        reused: true
      }
    }
    const dir = path.join(this.workDir, 'artifacts')
    fs.mkdirSync(dir, { recursive: true })
    const artifactPath = path.join(dir, `${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}-${argsHash}.txt`)
    fs.writeFileSync(artifactPath, content, 'utf8')
    this.cache.set(key, { artifactPath, content, expires: Date.now() + this.ttlMs })
    return { artifactPath, preview: this.preview(content), tokens: estimateTokens(content), reused: false }
  }

  /** TTL 内复用：命中返回完整内容，未命中 undefined。 */
  reuse(tool: string, argsHash: string): string | undefined {
    const cached = this.cache.get(this.key(tool, argsHash))
    if (cached && cached.expires > Date.now()) return cached.content
    return undefined
  }

  /** 取回 spill 全文；路径必须落在本工作目录 artifacts 下（防越界读）。 */
  get(artifactPath: string): string {
    const dir = path.resolve(this.workDir, 'artifacts')
    const resolved = path.resolve(artifactPath)
    if (resolved !== dir && !resolved.startsWith(dir + path.sep)) {
      throw new Error(`spill 取回越界：${artifactPath}`)
    }
    return fs.readFileSync(resolved, 'utf8')
  }

  private preview(content: string): string {
    const head = content.slice(0, 400)
    const tail = content.length > 600 ? content.slice(-200) : ''
    return `${head}${tail ? `\n…（中段省略）…\n${tail}` : ''}`
  }
}

/** 上下文内的 spill 占位文本（头/尾预览 + 取回提示）。 */
export function spillPlaceholder(result: SpillResult): string {
  return `${result.preview}\n[完整结果已 spill：${result.artifactPath}（约 ${result.tokens} token）；需要全文时用取回工具读取该路径，不要重复调用原工具。]`
}