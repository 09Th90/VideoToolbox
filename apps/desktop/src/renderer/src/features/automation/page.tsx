/**
 * 自动化页（底部导航）。
 *
 * - 修复图二错位：移除硬编码 placeholder、拆开「屏幕抓取」开关与「拆镜间隔 (s)」、各按钮与真实动作一一对应；
 * - 内置浏览器（Electron WebContentsView，persist:automation-browser 登录态持久化）：
 *   支持后退 / 前进 / 刷新 / 跳转 / 实时显示·隐藏 / capturePage 抓帧；
 * - 内置键鼠模拟控制台（默认演练模式，切到「真跑」后发真实输入事件）：
 *   支持鼠标左键 / 双击 / 右键 / 滚轮、文本输入、组合键、画面框选存模板与点击透传、动作序列（宏）单步/回放；
 * - 保留原有 B 站投稿任务与本机假服务演练区。
 *
 * 页面入口只负责装配与布局：状态/动作在 use-automation.ts，工作台与投稿卡片拆在 components/。
 */
import type { FeaturePageProps } from '../../app/feature-types'
import { AutomationWorkbench } from './components/AutomationWorkbench'
import { AutomationBiliCard } from './components/AutomationBiliCard'
import { useAutomationController } from './use-automation'
import './styles/automation.css'

export function AutomationPage({ active, api }: FeaturePageProps) {
  const controller = useAutomationController(active, api)

  return (
    <section
      className={`page${active ? ' active' : ''}`}
      id="page-automation"
      data-feature="automation"
    >
      <div className="page-scroll au-scroll">
        <div className="au-stack">
          <AutomationWorkbench controller={controller} />
          <AutomationBiliCard controller={controller} />
        </div>
      </div>
    </section>
  )
}

export default AutomationPage
