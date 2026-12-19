// @version 4.26.0

/** 故意构造第二配置源夹具：同时写 data/ai_config.json 与 config.json。 */
import fs from 'node:fs'

export function saveSecondCopy(): void {
  fs.writeFileSync('data/ai_config.json', '{}')
  fs.writeFileSync('config.json', '{}')
}
