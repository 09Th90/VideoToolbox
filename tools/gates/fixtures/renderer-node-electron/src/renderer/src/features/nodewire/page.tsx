// @version 4.24.0

import fs from 'node:fs'

export default function NodeWirePage() {
  return <div>{fs ? 'fs' : 'no-fs'}</div>
}
