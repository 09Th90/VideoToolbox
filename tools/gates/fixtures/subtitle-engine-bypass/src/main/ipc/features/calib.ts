// @version 4.26.1

/** 故意构造字幕引擎回流夹具：calib:run 重新 import 旧 TS 引擎。 */
import { processBuffer } from '../../services/calibrate'

export function runCalib(buffer: string): void {
  processBuffer(buffer, { mode: 'bi' })
}
