// @version 4.25.0

export default function CrossFeatureBPage({ active }: { active: boolean }) {
  return <section className={`page${active ? ' active' : ''}`}>积木乙页面</section>
}
