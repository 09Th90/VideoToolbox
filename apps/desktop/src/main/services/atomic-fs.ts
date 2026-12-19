// @version 4.26.1

/**
 * 主进程共享的原子写文件辅助（临时文件 + rename 替换）。
 *
 * 临时文件名带 pid + 自增序号，避免同进程同毫秒内并发写同一路径时互相踩 `.tmp`；
 * 任一步失败都会尽力清理残留临时文件后再把异常抛给调用方。
 */
import fs from 'node:fs'

let tmpSeq = 0

function tmpPathFor(target: string): string {
  tmpSeq += 1
  return `${target}.tmp-${process.pid}-${Date.now()}-${tmpSeq}`
}

function cleanupTmp(tmp: string): void {
  try {
    fs.rmSync(tmp, { force: true })
  } catch {
    /* 清理失败不掩盖原始异常 */
  }
}

export function writeTextAtomic(file: string, text: string): void {
  const tmp = tmpPathFor(file)
  try {
    fs.writeFileSync(tmp, text, 'utf8')
    fs.renameSync(tmp, file)
  } catch (error) {
    cleanupTmp(tmp)
    throw error
  }
}

export function copyFileAtomic(src: string, dest: string): void {
  const tmp = tmpPathFor(dest)
  try {
    fs.copyFileSync(src, tmp)
    fs.renameSync(tmp, dest)
  } catch (error) {
    cleanupTmp(tmp)
    throw error
  }
}