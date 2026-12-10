// @version 4.22.5

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Windows.Forms;

namespace VideoToolbox.Setup
{
    /// <summary>
    /// 安装程序视觉层：颜色、字体、圆角、文本与 DPI 缩放。
    /// 色值直接对齐渲染层 tokens.css 的深色主题，保证安装向导与主程序同一套品牌。
    /// </summary>
    internal static class Theme
    {
        public static readonly Color Bg = Color.FromArgb(23, 24, 27);
        public static readonly Color Sidebar = Color.FromArgb(28, 30, 33);
        public static readonly Color SidebarDeep = Color.FromArgb(19, 21, 24);
        public static readonly Color Card = Color.FromArgb(38, 41, 46);
        public static readonly Color CardHover = Color.FromArgb(44, 48, 55);
        public static readonly Color CardPressed = Color.FromArgb(35, 38, 43);
        public static readonly Color Border = Color.FromArgb(58, 62, 69);
        public static readonly Color BorderHover = Color.FromArgb(74, 80, 88);
        public static readonly Color Text = Color.FromArgb(232, 234, 237);
        public static readonly Color Dim = Color.FromArgb(155, 160, 168);
        public static readonly Color Faint = Color.FromArgb(130, 137, 143);
        public static readonly Color Accent = Color.FromArgb(69, 200, 119);
        public static readonly Color AccentHover = Color.FromArgb(86, 214, 133);
        public static readonly Color AccentPressed = Color.FromArgb(55, 176, 102);
        public static readonly Color AccentInk = Color.FromArgb(9, 28, 17);
        public static readonly Color AccentSoft = Color.FromArgb(32, 61, 44);
        public static readonly Color Danger = Color.FromArgb(226, 96, 96);
        public static readonly Color DangerHover = Color.FromArgb(238, 112, 112);
        public static readonly Color DangerSoft = Color.FromArgb(66, 35, 38);
        public static readonly Color Warn = Color.FromArgb(230, 168, 72);
        public static readonly Color WarnSoft = Color.FromArgb(60, 48, 28);
        public static readonly Color InputBg = Color.FromArgb(43, 46, 51);
        public static readonly Color InputBgFocus = Color.FromArgb(46, 50, 55);
        public static readonly Color InputDisabled = Color.FromArgb(34, 36, 40);
        public static readonly Color LogBg = Color.FromArgb(18, 19, 21);
        public static readonly Color Overlay = Color.FromArgb(12, 13, 15);

        private static readonly Dictionary<string, Font> FontCache = new Dictionary<string, Font>();
        private static readonly object FontLock = new object();

        /// <summary>当前窗口的 DPI 缩放系数（96 DPI = 1.0）。</summary>
        public static float Scale = 1f;

        public static float Px(float value)
        {
            return value * Scale;
        }

        public static int Pxi(float value)
        {
            return (int)Math.Round(value * Scale);
        }

        public static Font F(float points, FontStyle style)
        {
            string key = points.ToString("0.##") + "|" + (int)style;
            lock (FontLock)
            {
                Font font;
                if (FontCache.TryGetValue(key, out font)) return font;
                font = new Font("Microsoft YaHei UI", points, style, GraphicsUnit.Point);
                FontCache[key] = font;
                return font;
            }
        }

        public static Font F(float points)
        {
            return F(points, FontStyle.Regular);
        }

        public static GraphicsPath Round(RectangleF rect, float radius)
        {
            GraphicsPath path = new GraphicsPath();
            if (radius <= 0.5f || rect.Width <= 0 || rect.Height <= 0)
            {
                path.AddRectangle(rect);
                return path;
            }
            float d = Math.Min(radius * 2f, Math.Min(rect.Width, rect.Height));
            path.AddArc(rect.X, rect.Y, d, d, 180, 90);
            path.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
            path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
            path.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        public static void FillRound(Graphics g, RectangleF rect, float radius, Color color)
        {
            using (GraphicsPath path = Round(rect, radius))
            using (SolidBrush brush = new SolidBrush(color))
            {
                g.FillPath(brush, path);
            }
        }

        public static void StrokeRound(Graphics g, RectangleF rect, float radius, Color color, float width)
        {
            using (GraphicsPath path = Round(rect, radius))
            using (Pen pen = new Pen(color, width))
            {
                g.DrawPath(pen, path);
            }
        }

        public static void FillRoundGradient(Graphics g, RectangleF rect, float radius, Color from, Color to, float angle)
        {
            if (rect.Width <= 0 || rect.Height <= 0) return;
            using (GraphicsPath path = Round(rect, radius))
            using (LinearGradientBrush brush = new LinearGradientBrush(rect, from, to, angle))
            {
                g.FillPath(brush, path);
            }
        }

        /// <summary>在矩形内绘制单行/多行文本，默认垂直居中。</summary>
        public static void Str(Graphics g, string text, Font font, Color color, RectangleF rect,
            ContentAlignment align, bool wrap)
        {
            if (string.IsNullOrEmpty(text)) return;
            using (StringFormat sf = new StringFormat(StringFormat.GenericTypographic))
            {
                sf.Alignment = HorizontalOf(align);
                sf.LineAlignment = VerticalOf(align);
                sf.Trimming = StringTrimming.EllipsisCharacter;
                sf.HotkeyPrefix = HotkeyPrefix.None;
                if (!wrap) sf.FormatFlags |= StringFormatFlags.NoWrap;
                if (wrap) sf.FormatFlags |= StringFormatFlags.LineLimit;
                using (SolidBrush brush = new SolidBrush(color))
                {
                    g.DrawString(text, font, brush, rect, sf);
                }
            }
        }

        public static void Str(Graphics g, string text, Font font, Color color, RectangleF rect)
        {
            Str(g, text, font, color, rect, ContentAlignment.MiddleLeft, false);
        }

        public static SizeF Measure(Graphics g, string text, Font font, float width, bool wrap)
        {
            using (StringFormat sf = new StringFormat(StringFormat.GenericTypographic))
            {
                if (!wrap) sf.FormatFlags |= StringFormatFlags.NoWrap;
                return g.MeasureString(text, font, new SizeF(width, 10000f), sf);
            }
        }

        private static StringAlignment HorizontalOf(ContentAlignment align)
        {
            switch (align)
            {
                case ContentAlignment.TopCenter:
                case ContentAlignment.MiddleCenter:
                case ContentAlignment.BottomCenter:
                    return StringAlignment.Center;
                case ContentAlignment.TopRight:
                case ContentAlignment.MiddleRight:
                case ContentAlignment.BottomRight:
                    return StringAlignment.Far;
                default:
                    return StringAlignment.Near;
            }
        }

        private static StringAlignment VerticalOf(ContentAlignment align)
        {
            switch (align)
            {
                case ContentAlignment.TopLeft:
                case ContentAlignment.TopCenter:
                case ContentAlignment.TopRight:
                    return StringAlignment.Near;
                case ContentAlignment.BottomLeft:
                case ContentAlignment.BottomCenter:
                case ContentAlignment.BottomRight:
                    return StringAlignment.Far;
                default:
                    return StringAlignment.Center;
            }
        }

        /// <summary>绘制品牌标记：绿色圆角方块 + 白色播放三角。</summary>
        public static void DrawLogo(Graphics g, RectangleF rect)
        {
            float radius = rect.Width * 0.22f;
            using (GraphicsPath path = Round(rect, radius))
            using (LinearGradientBrush brush = new LinearGradientBrush(rect,
                Color.FromArgb(88, 222, 141), Color.FromArgb(42, 166, 95), 55f))
            {
                g.FillPath(brush, path);
            }
            // 顶部高光
            RectangleF gloss = new RectangleF(rect.X + rect.Width * 0.06f, rect.Y + rect.Height * 0.05f,
                rect.Width * 0.88f, rect.Height * 0.44f);
            using (GraphicsPath gp = Round(gloss, radius * 0.8f))
            using (SolidBrush b = new SolidBrush(Color.FromArgb(26, 255, 255, 255)))
            {
                g.FillPath(b, gp);
            }
            // 白色播放三角
            float cx = rect.X + rect.Width * 0.53f;
            float cy = rect.Y + rect.Height * 0.5f;
            float half = rect.Width * 0.19f;
            PointF[] tri = new PointF[]
            {
                new PointF(cx - half * 0.72f, cy - half),
                new PointF(cx - half * 0.72f, cy + half),
                new PointF(cx + half * 1.02f, cy)
            };
            using (SolidBrush white = new SolidBrush(Color.White))
            {
                g.FillPolygon(white, tri);
            }
            using (Pen edge = new Pen(Color.FromArgb(40, 255, 255, 255), Math.Max(1f, rect.Width * 0.006f)))
            using (GraphicsPath path = Round(rect, radius))
            {
                g.DrawPath(edge, path);
            }
        }
    }
}
