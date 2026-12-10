// @version 4.22.5

/** 故意构造 calib 双写夹具：calib 六字段绕过 settings:patch，回落到 config 写回。 */
import { updateConfig } from '../../services/config'

export function saveCalib(patch: { calib?: Record<string, unknown> }): void {
  updateConfig({ calib: patch.calib })
}
