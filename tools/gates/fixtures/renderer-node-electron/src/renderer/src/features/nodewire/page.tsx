// @version 4.26.1

import fs from 'node:fs'

export default function NodeWirePage() {
  return <div>{fs ? 'fs' : 'no-fs'}</div>
}
