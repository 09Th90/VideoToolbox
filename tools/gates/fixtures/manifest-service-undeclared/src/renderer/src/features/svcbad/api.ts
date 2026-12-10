// @version 4.22.5

/**
 * 违规夹具：页面直接调用两个宿主服务，但 feature.json.services 为空，
 * 门禁应报 manifest-service-undeclared（info.probe + settings.get）。
 */
export interface ServiceBridge {
  infoProbe?: (path: string) => Promise<unknown>
  settingsGet?: () => Promise<unknown>
}

export async function readServices(bridge: ServiceBridge | undefined, path: string): Promise<unknown> {
  if (!bridge) return null
  const settings = bridge.settingsGet ? await bridge.settingsGet() : null
  const info = bridge.infoProbe ? await bridge.infoProbe(path) : null
  return { settings, info }
}
