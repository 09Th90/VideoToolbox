// @version 4.22.5

/**
 * 内联 SVG 图标库（Fluent 线性风格，stroke=currentColor）。
 * 直接复用旧版图标路径，保证视觉不变，不再依赖图标字体或网络资源。
 */
const iconPaths: Record<string, string> = {
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  home: '<path d="M3.5 10.4L12 3.6l8.5 6.8"/><path d="M5.6 9.3V20h12.8V9.3"/><path d="M9.6 20v-5.4h4.8V20"/>',
  microphone:
    '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.8 11.2a6.2 6.2 0 0 0 12.4 0M12 17.4V21M8.6 21h6.8"/>',
  robot:
    '<rect x="4" y="7.5" width="16" height="12" rx="3"/><path d="M12 3v4.5M2.6 12.2v3.6M21.4 12.2v3.6"/><circle cx="9" cy="12.4" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="12.4" r="1" fill="currentColor" stroke="none"/><path d="M9.2 16h5.6"/>',
  palette:
    '<path d="M12 3a9 9 0 1 0 0 18c1.2 0 2-.9 2-2 0-1.6 1-2.5 2.5-2.5H19a2.8 2.8 0 0 0 2-4.8A9 9 0 0 0 12 3z"/><circle cx="7.6" cy="10.2" r="1" fill="currentColor" stroke="none"/><circle cx="10.4" cy="7.2" r="1" fill="currentColor" stroke="none"/><circle cx="14.8" cy="7.6" r="1" fill="currentColor" stroke="none"/>',
  update:
    '<path d="M20 11a8 8 0 0 0-14-5.3L4 8M4 4v4h4M4 13a8 8 0 0 0 14 5.3L20 16M20 20v-4h-4"/>',
  download: '<path d="M12 3v11M7.5 9.5L12 14l4.5-4.5M5 19h14"/>',
  video: '<rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10.2l5-3.1v9.8l-5-3.1"/>',
  font: '<path d="M4.5 7V5h7v2M8 5v14M5.5 19h5"/><path d="M14.5 19l3.1-9 3.4 9M15.6 16h4.3"/>',
  cut: '<circle cx="6.2" cy="6.2" r="2.4"/><circle cx="6.2" cy="17.8" r="2.4"/><path d="M8.3 7.9L20 18M8.3 16.1L20 6M9.6 12h.01"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14-5.3L4 8M4 4v4h4M4 13a8 8 0 0 0 14 5.3L20 16M20 20v-4h-4"/>',
  settings:
    '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.9 1.9M16.6 16.6l1.9 1.9M18.5 5.5l-1.9 1.9M7.4 16.6l-1.9 1.9"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  folderAdd:
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10.5v5M9.5 13h5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  saveAs: '<path d="M6 3h8l4 4v14H6z"/><path d="M9 3v5h6M9 12h6M9 16h3"/><path d="M16.5 14.5l4 4M18.5 12.5l-6 6L12 19l.5-2.5z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M6.5 7l1 13h9l1-13M10 11v6M14 11v6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="M8 5.5v13l11-6.5z"/>',
  playSolid: '<path fill="currentColor" stroke="none" d="M8 5.5v13l11-6.5z"/>',
  pause: '<rect x="7" y="6" width="3.4" height="12" rx="1" fill="currentColor" stroke="none"/><rect x="13.6" y="6" width="3.4" height="12" rx="1" fill="currentColor" stroke="none"/>',
  caretLeft: '<path fill="currentColor" stroke="none" d="M14.5 5.5L8 12l6.5 6.5z"/>',
  caretRight: '<path fill="currentColor" stroke="none" d="M9.5 5.5L16 12l-6.5 6.5z"/>',
  merge: '<path d="M12 4v16M8.5 8.2l3.5-3 3.5 3M8.5 15.8l3.5 3 3.5-3"/>',
  pageLeft: '<path d="M7 5v14M16.5 7l-4.2 5 4.2 5"/>',
  pageRight: '<path d="M17 5v14M7.5 7l4.2 5-4.2 5"/>',
  arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  history: '<path d="M3.2 12a8.8 8.8 0 1 0 2.8-6.4M3.5 4.5v4h4"/><path d="M12 8v4l3 2"/>',
  redo: '<path d="M20.8 12a8.8 8.8 0 1 1-2.8-6.4M20.5 4.5v4h-4"/><path d="M12 8v4l3 2"/>',
  film: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 9.5h16M4 14.5h16M8 5v14M16 5v14"/>',
  media: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9.5" cy="10.5" r="1.6"/><path d="M5 17l4.2-4.2 3.3 3.3 3-3L19 16.6"/>',
  list: '<path d="M8.6 7H20M8.6 12H20M8.6 17H20"/><circle cx="4.6" cy="7" r="1" fill="currentColor" stroke="none"/><circle cx="4.6" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="4.6" cy="17" r="1" fill="currentColor" stroke="none"/>',
  send: '<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>',
  certificate: '<circle cx="12" cy="9" r="5.4"/><path d="M8.8 13.4L7 21l5-2.4L17 21l-1.8-7.6"/>',
  document: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9.5 12h5M9.5 16h5"/>',
  code: '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 6l-3 12"/>',
  paste: '<rect x="6" y="5.5" width="12" height="15" rx="2"/><path d="M9.5 5.5a2 2 0 0 1 2-2h1a2 2 0 0 1 2 2M9.5 11h5M9.5 15h3.5"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  playCircle: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5v7l6-3.5z"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.8"/>',
  export: '<path d="M12 15.5V4M7.5 8.5L12 4l4.5 4.5M5 19.5h14"/>',
  logo: '<rect x="2" y="2" width="20" height="20" rx="6" fill="var(--accent)" stroke="none"/><path fill="#fff" stroke="none" d="M10 7.6v8.8L17 12z"/>',
  winMin: '<path d="M5 12h14" stroke-width="1.4"/>',
  snapLayouts: '<rect x="4.5" y="4.5" width="15" height="15" rx="2.5" stroke-width="1.4"/><path d="M9.5 4.5v5.5H4.5" stroke-width="1.4"/>',
  winMax: '<rect x="5.5" y="5.5" width="13" height="13" rx="1.5" stroke-width="1.4"/>',
  winRestore: '<path d="M8.5 8.5h10v10h-10z M5.5 15.5v-10h10" stroke-width="1.4"/>',
  winClose: '<path d="M6 6l12 12M18 6L6 18" stroke-width="1.5"/>',
  warning: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.2v.1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.6v.1"/>',
  success: '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.2l2.4 2.4 4.6-5"/>'
}

export interface IconProps {
  name: string
  size?: number
  className?: string
  title?: string
}

export function Icon({ name, size = 16, className, title }: IconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      aria-label={title}
      dangerouslySetInnerHTML={{ __html: iconPaths[name] || '' }}
    />
  )
}

export { iconPaths }
