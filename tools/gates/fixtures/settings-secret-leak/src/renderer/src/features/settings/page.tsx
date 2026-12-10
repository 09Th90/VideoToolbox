// @version 4.22.5

/** 故意构造密钥泄漏夹具：日志 / stdout / stderr / argv / 异常都带明文。 */
export function SettingsPage({ values, patch }: any) {
  console.log('ai.key =', values.ai.key)
  process.stdout.write(String(patch.ai.key))
  process.stderr.write(String(values.asr.key))
  process.argv.push(String(values.ai.key))
  throw new Error('保存失败：' + values.ai.key)
}
