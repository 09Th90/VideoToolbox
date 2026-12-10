// @version 4.22.5

import { useState } from 'react'
import { sectionLabel } from './components/x'

export default function CrossFeatureAPage({ active }: { active: boolean }) {
  const [count] = useState(0)
  return (
    <section className={`page${active ? ' active' : ''}`}>
      {sectionLabel} #{count}
    </section>
  )
}
