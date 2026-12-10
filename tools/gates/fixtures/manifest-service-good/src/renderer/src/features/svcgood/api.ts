// @version 4.22.5

/**
 * 合规夹具：页面通过 api.infoProbe 使用宿主服务，
 * feature.json 已声明 { id: "info.probe", channel: "info:probe" }。
 */
export interface ProbeBridge {
  infoProbe?: (path: string) => Promise<unknown>
}

export async function probeFile(bridge: ProbeBridge | undefined, path: string): Promise<unknown> {
  if (!bridge?.infoProbe) return null
  return bridge.infoProbe(path)
}
