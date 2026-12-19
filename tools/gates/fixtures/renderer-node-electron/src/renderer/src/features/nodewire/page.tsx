// @version 4.26.0

import fs from 'node:fs'

export default function NodeWirePage() {
  return <div>{fs ? 'fs' : 'no-fs'}</div>
}
