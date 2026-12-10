// @version 4.22.5

// 一次性桌面缩略图捕获（P6-5 正基线；非生产，不进 build/tsconfig）。
// 用法：electron desktop_capture_once.js <out.png>
const { app, desktopCapturer, screen } = require('electron')
const fs = require('fs')

const out = process.argv[2]

app.whenReady().then(async () => {
  try {
    const sf = screen.getPrimaryDisplay().scaleFactor
    const size = screen.getPrimaryDisplay().size
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(size.width * sf),
        height: Math.round(size.height * sf)
      }
    })
    const src = sources.find((s) => s.thumbnail && !s.thumbnail.isEmpty())
    if (!src) throw new Error('no screen source')
    fs.writeFileSync(out, src.thumbnail.toPNG())
    console.log(JSON.stringify({
      ok: true,
      w: src.thumbnail.getSize().width,
      h: src.thumbnail.getSize().height,
      sf
    }))
  } catch (error) {
    console.log(JSON.stringify({ ok: false, error: String(error && error.message || error) }))
  }
  app.quit()
})
