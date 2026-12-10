// @version 4.22.5

import fs from 'node:fs'

export default function NodeWirePage() {
  return <div>{fs ? 'fs' : 'no-fs'}</div>
}
