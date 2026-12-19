// @version 4.26.1

import { useState } from 'react'

export default function GoodPage({ active }: { active: boolean }) {
  const [count] = useState(0)
  return <section className={`page${active ? ' active' : ''}`}>{count}</section>
}
