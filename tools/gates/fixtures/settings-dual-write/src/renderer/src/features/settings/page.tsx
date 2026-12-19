// @version 4.26.1

/** 故意构造双写夹具：设置页绕过 config.save，直连 config:set。 */
export function SettingsPage({ api }: { api: { configSet(patch: unknown): void } }) {
  api.configSet({ ai: { key: 'sk-dual-write-fixture' } })
}
