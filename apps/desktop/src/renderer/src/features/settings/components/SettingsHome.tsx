// @version 4.22.5

/**
 * 设置首页（对齐原版 v3 的六入口卡）。
 *
 * 只负责入口的视觉与跳转，不读取配置；详情仍由 page.tsx 的分组渲染承担。
 */
import type { ReactNode } from 'react'
import { Icon } from '../../../ui/Icon'
import { SchemaIssues } from './SchemaIssues'
import type { SettingsIssue } from '../schema/types'

export type SettingsEntryId = 'ai' | 'asr' | 'subtitle' | 'storage' | 'appearance' | 'about'

export interface SettingsEntry {
  id: SettingsEntryId
  icon: string
  title: string
  caption: string
}

export const SETTINGS_ENTRIES: SettingsEntry[] = [
  { id: 'ai', icon: 'robot', title: '全局 AI', caption: '接口 A（工具箱自身）/ 接口 B（字幕引擎与校准）；密钥独立存放' },
  { id: 'asr', icon: 'microphone', title: 'ASR 语音识别', caption: '语音转文字的来源、协议与语言；保存后写入引擎转录配置' },
  { id: 'subtitle', icon: 'font', title: '字幕引擎与校准', caption: '引擎运行参数、AI 校准与校准知识同步；只改文字，不动时间轴' },
  { id: 'storage', icon: 'download', title: '下载与存储', caption: '默认目录、数据根目录、下载 Cookie 与并发；不写系统盘' },
  { id: 'appearance', icon: 'palette', title: '界面与外观', caption: '主题、缩放、主题色、6 页背景与遮罩；遮罩使用拉条即时生效' },
  { id: 'about', icon: 'update', title: '更新与关于', caption: '版本检查、更新日志与项目信息；不改变当前配置' }
]

export function SettingsHome({
  status,
  issues,
  onOpen
}: {
  status: ReactNode
  issues: SettingsIssue[]
  onOpen: (id: SettingsEntryId) => void
}) {
  return (
    <>
      <div className="page-head">
        <div className="page-title">设置</div>
        <div className="page-caption">全局设置对下载、字幕引擎等所有功能统一生效</div>
      </div>

      <div className="page-scroll settings-scroll">
        <div className="page-stack">
          {status}
          <SchemaIssues issues={issues} />

          <div className="stg-intro">
            <span className="stg-intro-title">配置分区</span>
            <span className="stg-intro-caption">6 个分区；每块进入独立二级页，返回即可继续切换</span>
          </div>

          <div className="stg-entry-grid">
            {SETTINGS_ENTRIES.map((item) => (
              <button
                key={item.id}
                type="button"
                className="stg-entry"
                data-entry={item.id}
                onClick={() => onOpen(item.id)}
              >
                <span className="stg-entry-icon">
                  <Icon name={item.icon} size={19} />
                </span>
                <span className="stg-entry-text">
                  <span className="stg-entry-title">{item.title}</span>
                  <span className="stg-entry-caption">{item.caption}</span>
                </span>
                <span className="stg-entry-go">
                  <Icon name="chevronRight" size={16} />
                </span>
              </button>
            ))}
          </div>

          <div className="stg-foot">
            <span>配置文件位于本机 data 目录；修改在对应二级页内保存后立即写入，不经过云端。</span>
          </div>
        </div>
      </div>
    </>
  )
}
