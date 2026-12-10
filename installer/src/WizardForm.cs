// @version 4.22.5

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Windows.Forms;

namespace VideoToolbox.Setup
{
    internal enum ButtonVisual
    {
        Primary,
        Secondary,
        Ghost,
        Danger
    }

    /// <summary>
    /// 自研安装向导外壳：无边框深色窗口、左侧步骤条、标题栏、底部导航。
    /// 不继承任何第三方控件库，所有视觉均由 GDI+ 自绘。
    /// </summary>
    internal abstract class WizardForm : Form
    {
        protected const int BaseWidth = 920;
        protected const int BaseHeight = 590;
        protected const int TitleHeight = 44;
        protected const int SidebarWidth = 272;
        protected const int FooterHeight = 72;

        private sealed class HitArea
        {
            public string Tag;
            public Rectangle Rect;
            public Action Action;
            public bool Enabled;
        }

        private readonly List<HitArea> _hits = new List<HitArea>();
        private string _hoverTag;
        private string _pressedTag;
        private bool _initialized;

        protected int PageIndex;
        protected TextBox PrimaryBox;
        protected TextBox SecondaryBox;
        protected bool CloseArmed = true;

        protected WizardForm()
        {
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.None;
            BackColor = Theme.Bg;
            ForeColor = Theme.Text;
            Font = Theme.F(10f);
            KeyPreview = true;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowIcon = false;
            Text = BuildInfo.ProductName + " 安装程序";
            DoubleBuffered = true;

            Theme.Scale = 1f;
            ClientSize = new Size(BaseWidth, BaseHeight);

            PrimaryBox = CreateInput();
            SecondaryBox = CreateInput();
        }

        protected float S
        {
            get { return Theme.Scale; }
        }

        protected int Px(float value)
        {
            return Theme.Pxi(value);
        }

        protected Rectangle R(float x, float y, float w, float h)
        {
            return new Rectangle(Px(x), Px(y), Px(w), Px(h));
        }

        protected Rectangle BodyRect
        {
            get { return R(SidebarWidth + 42, 164, BaseWidth - SidebarWidth - 84, BaseHeight - FooterHeight - 184); }
        }

        protected abstract string PageTitle { get; }
        protected abstract string PageSubtitle { get; }
        protected abstract string[] Steps { get; }
        protected abstract int StepForPage { get; }
        protected abstract string PrimaryText { get; }
        protected virtual string SecondaryText { get { return "上一步"; } }
        protected virtual bool PrimaryEnabled { get { return true; } }
        protected virtual ButtonVisual PrimaryStyle { get { return ButtonVisual.Primary; } }
        protected virtual bool ShowBack { get { return PageIndex > 0 && PageIndex < 3; } }
        protected virtual bool ShowCancel { get { return PageIndex < 3; } }
        protected virtual bool Busy { get { return false; } }
        protected virtual string FooterLeft { get { return BuildInfo.ProductName + "  " + BuildInfo.Edition + "  ·  自研安装程序"; } }

        protected abstract void PaintPage(Graphics g, Rectangle body);
        protected abstract void UpdateInputs();
        protected abstract void OnPrimary();
        protected virtual void OnSecondary() { }
        protected virtual void OnCancel() { Close(); }
        protected virtual void OnPageChanged(int oldPage, int newPage) { }
        protected virtual bool CanClose()
        {
            return !Busy;
        }

        protected void GoToPage(int page)
        {
            int old = PageIndex;
            PageIndex = page;
            _hoverTag = null;
            OnPageChanged(old, page);
            UpdateInputs();
            Invalidate();
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            Theme.Scale = DeviceDpi / 96f;
            ClientSize = new Size(Px(BaseWidth), Px(BaseHeight));
            Native.EnableRoundedCorners(Handle);
            _initialized = true;
            UpdateInputs();
        }

        protected override void OnDpiChanged(DpiChangedEventArgs e)
        {
            base.OnDpiChanged(e);
            Theme.Scale = DeviceDpi / 96f;
            ClientSize = new Size(Px(BaseWidth), Px(BaseHeight));
            UpdateInputs();
            Invalidate();
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ClassStyle |= 0x20000; // CS_DROPSHADOW
                return cp;
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Theme.Scale = DeviceDpi / 96f;
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            g.Clear(Theme.Bg);
            _hits.Clear();

            DrawTitleBar(g);
            DrawSidebar(g);
            DrawHeader(g);
            PaintPage(g, BodyRect);
            DrawFooter(g);

            using (Pen border = new Pen(Theme.Border, 1f))
            {
                g.DrawRectangle(border, 0, 0, Width - 1, Height - 1);
            }
        }

        private void DrawTitleBar(Graphics g)
        {
            Rectangle bar = new Rectangle(0, 0, Width, Px(TitleHeight));
            using (SolidBrush b = new SolidBrush(Theme.Sidebar)) g.FillRectangle(b, bar);
            using (Pen line = new Pen(Theme.Border, 1f))
                g.DrawLine(line, 0, bar.Bottom - 1, Width, bar.Bottom - 1);

            Rectangle logo = R(18, 12, 20, 20);
            Theme.DrawLogo(g, logo);
            Txt(g, BuildInfo.ProductName + " 安装程序", Theme.F(9f), Theme.Dim,
                new Rectangle(Px(46), 0, Px(420), bar.Height),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            Rectangle min = new Rectangle(Width - Px(88), 0, Px(44), bar.Height);
            Rectangle close = new Rectangle(Width - Px(44), 0, Px(44), bar.Height);

            bool minHover = _hoverTag == "min";
            bool closeHover = _hoverTag == "close" && CloseArmed;
            if (minHover) using (SolidBrush b = new SolidBrush(Color.FromArgb(18, 255, 255, 255)))
                g.FillRectangle(b, min);
            if (closeHover) using (SolidBrush b = new SolidBrush(Theme.DangerSoft))
                g.FillRectangle(b, close);

            Color glyph = CloseArmed ? Theme.Dim : Theme.Faint;
            using (Pen pen = new Pen(glyph, Math.Max(1f, S * 1.2f)))
            {
                int cx = min.Left + min.Width / 2;
                int cy = min.Top + min.Height / 2;
                g.DrawLine(pen, cx - Px(5), cy, cx + Px(5), cy);

                cx = close.Left + close.Width / 2;
                cy = close.Top + close.Height / 2;
                g.DrawLine(pen, cx - Px(4), cy - Px(4), cx + Px(4), cy + Px(4));
                g.DrawLine(pen, cx + Px(4), cy - Px(4), cx - Px(4), cy + Px(4));
            }

            AddHit("min", min, delegate { WindowState = FormWindowState.Minimized; }, true);
            AddHit("close", close, delegate { TryClose(); }, CloseArmed);
        }

        private void DrawSidebar(Graphics g)
        {
            Rectangle side = new Rectangle(0, Px(TitleHeight), Px(SidebarWidth), Height - Px(TitleHeight));
            using (LinearGradientBrush brush = new LinearGradientBrush(side, Theme.Sidebar, Theme.SidebarDeep, 90f))
                g.FillRectangle(brush, side);
            using (Pen line = new Pen(Theme.Border, 1f))
                g.DrawLine(line, side.Right - 1, side.Top, side.Right - 1, side.Bottom);

            // 低对比度品牌装饰：同心圆
            using (Pen ring = new Pen(Color.FromArgb(16, Theme.Accent), Math.Max(1f, S)))
            {
                g.DrawEllipse(ring, Px(-120), Px(BaseHeight - 210), Px(320), Px(320));
                g.DrawEllipse(ring, Px(-90), Px(BaseHeight - 180), Px(260), Px(260));
                g.DrawEllipse(ring, Px(-60), Px(BaseHeight - 150), Px(200), Px(200));
            }

            Rectangle logo = R(34, 74, 50, 50);
            Theme.DrawLogo(g, logo);
            Txt(g, BuildInfo.ProductName, Theme.F(15f, FontStyle.Bold), Theme.Text,
                R(98, 76, 150, 28), TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, BuildInfo.Edition, Theme.F(8.5f), Theme.Dim,
                R(98, 104, 160, 18), TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, "v" + BuildInfo.Version, Theme.F(8.5f), Theme.Faint,
                R(98, 122, 160, 18), TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            using (Pen line = new Pen(Theme.Border, 1f))
                g.DrawLine(line, Px(34), Px(166), Px(SidebarWidth - 34), Px(166));

            string[] steps = Steps;
            int startY = 200;
            int stepGap = 52;
            int active = Math.Max(0, Math.Min(steps.Length - 1, StepForPage));

            for (int i = 0; i < steps.Length; i++)
            {
                int cy = startY + i * stepGap;
                bool done = i < active;
                bool current = i == active;

                if (i < steps.Length - 1)
                {
                    using (Pen line = new Pen(i < active ? Theme.Accent : Theme.Border, Math.Max(1f, S * 1.2f)))
                        g.DrawLine(line, Px(50), Px(cy + 12), Px(50), Px(cy + stepGap - 12));
                }

                Rectangle circle = R(39, cy, 22, 22);
                if (done)
                {
                    Theme.FillRound(g, circle, Px(11), Color.FromArgb(46, Theme.Accent));
                    DrawCheckGlyph(g, circle, Theme.Accent);
                }
                else if (current)
                {
                    Theme.FillRound(g, circle, Px(11), Theme.Accent);
                    Txt(g, (i + 1).ToString(), Theme.F(8.5f, FontStyle.Bold), Theme.AccentInk,
                        circle, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
                }
                else
                {
                    Theme.StrokeRound(g, circle, Px(11), Theme.Border, Math.Max(1f, S));
                    Txt(g, (i + 1).ToString(), Theme.F(8.5f, FontStyle.Bold), Theme.Faint,
                        circle, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
                }

                Color color = current ? Theme.Text : (done ? Theme.Dim : Theme.Faint);
                Txt(g, steps[i], current ? Theme.F(10f, FontStyle.Bold) : Theme.F(10f), color,
                    R(72, cy - 2, 180, 26), TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }

            Txt(g, "自研安装程序", Theme.F(7.5f), Theme.Faint,
                R(34, BaseHeight - 62, 190, 16), TextFormatFlags.Left | TextFormatFlags.VerticalCenter);
            Txt(g, "仅使用 Windows 系统组件", Theme.F(7.5f), Theme.Faint,
                R(34, BaseHeight - 44, 210, 16), TextFormatFlags.Left | TextFormatFlags.VerticalCenter);
        }

        private void DrawHeader(Graphics g)
        {
            Txt(g, PageTitle, Theme.F(22f, FontStyle.Bold), Theme.Text,
                R(SidebarWidth + 42, 78, BaseWidth - SidebarWidth - 84, 38),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            Txt(g, PageSubtitle, Theme.F(10f), Theme.Dim,
                R(SidebarWidth + 42, 120, BaseWidth - SidebarWidth - 84, 30),
                TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);
        }

        private void DrawFooter(Graphics g)
        {
            int top = Height - Px(FooterHeight);
            using (SolidBrush b = new SolidBrush(Theme.Bg))
                g.FillRectangle(b, new Rectangle(Px(SidebarWidth), top, Width - Px(SidebarWidth), Height - top));
            using (Pen line = new Pen(Theme.Border, 1f))
                g.DrawLine(line, Px(SidebarWidth), top, Width, top);

            string left = FooterLeft;
            Txt(g, left, Theme.F(8.5f), Theme.Faint,
                R(SidebarWidth + 42, top, 360, FooterHeight),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);

            int btnH = 40;
            int btnY = top + (FooterHeight - btnH) / 2;
            int right = BaseWidth - 40;

            Rectangle primary = R(right - 132, btnY, 132, btnH);
            DrawButton(g, "primary", primary, PrimaryText, PrimaryStyle, PrimaryEnabled && !Busy);
            AddHit("primary", primary, delegate { OnPrimary(); }, PrimaryEnabled && !Busy);

            if (ShowBack)
            {
                Rectangle secondary = R(right - 132 - 12 - 104, btnY, 104, btnH);
                DrawButton(g, "secondary", secondary, SecondaryText, ButtonVisual.Secondary, true);
                AddHit("secondary", secondary, delegate { OnSecondary(); }, true);
            }

            if (ShowCancel)
            {
                Rectangle cancel = R(SidebarWidth + 38, btnY, 88, btnH);
                DrawButton(g, "cancel", cancel, "取消", ButtonVisual.Ghost, !Busy);
                AddHit("cancel", cancel, delegate { TryClose(); }, !Busy);
            }
        }

        protected void DrawButton(Graphics g, string tag, Rectangle rect, string text, ButtonVisual kind, bool enabled)
        {
            bool hover = enabled && _hoverTag == tag;
            bool pressed = enabled && _pressedTag == tag;
            Color fill;
            Color border;
            Color fore;

            if (!enabled)
            {
                fill = Color.FromArgb(36, 39, 44);
                border = Color.FromArgb(48, 52, 58);
                fore = Theme.Faint;
            }
            else if (kind == ButtonVisual.Primary)
            {
                fill = pressed ? Theme.AccentPressed : (hover ? Theme.AccentHover : Theme.Accent);
                border = fill;
                fore = Theme.AccentInk;
            }
            else if (kind == ButtonVisual.Danger)
            {
                fill = pressed ? Color.FromArgb(196, 72, 72) : (hover ? Theme.DangerHover : Theme.Danger);
                border = fill;
                fore = Color.White;
            }
            else if (kind == ButtonVisual.Secondary)
            {
                fill = pressed ? Theme.CardPressed : (hover ? Theme.CardHover : Theme.Card);
                border = hover ? Theme.BorderHover : Theme.Border;
                fore = Theme.Text;
            }
            else
            {
                fill = pressed ? Color.FromArgb(12, 255, 255, 255) : (hover ? Color.FromArgb(10, 255, 255, 255) : Color.Transparent);
                border = Color.Transparent;
                fore = hover ? Theme.Text : Theme.Dim;
            }

            Theme.FillRound(g, rect, Px(8), fill);
            if (border != Color.Transparent)
                Theme.StrokeRound(g, rect, Px(8), border, Math.Max(1f, S));
            Txt(g, text, Theme.F(10f, kind == ButtonVisual.Primary ? FontStyle.Bold : FontStyle.Regular), fore,
                rect, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
        }

        protected void DrawCheck(Graphics g, string tag, Rectangle rect, bool value, string title,
            string description, bool enabled)
        {
            bool hover = enabled && _hoverTag == tag;
            if (hover) Theme.FillRound(g, rect, Px(8), Color.FromArgb(14, 255, 255, 255));

            int boxSize = 18;
            Rectangle box = new Rectangle(rect.X + Px(2), rect.Y + (description == null ? (rect.Height - Px(boxSize)) / 2 : Px(3)),
                Px(boxSize), Px(boxSize));

            if (value)
            {
                Theme.FillRound(g, box, Px(5), enabled ? Theme.Accent : Color.FromArgb(52, 90, 66));
                DrawCheckGlyph(g, box, enabled ? Theme.AccentInk : Theme.Faint);
            }
            else
            {
                Theme.FillRound(g, box, Px(5), enabled ? Theme.InputBg : Theme.InputDisabled);
                Theme.StrokeRound(g, box, Px(5), enabled ? Theme.BorderHover : Theme.Border, Math.Max(1f, S));
            }

            Color titleColor = enabled ? Theme.Text : Theme.Faint;
            int textX = box.Right + Px(12);
            int textW = rect.Right - textX;
            if (description == null)
            {
                Txt(g, title, Theme.F(10f), titleColor,
                    new Rectangle(textX, rect.Y, textW, rect.Height),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }
            else
            {
                Txt(g, title, Theme.F(10f), titleColor,
                    new Rectangle(textX, rect.Y, textW, Px(20)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                Txt(g, description, Theme.F(8.5f), enabled ? Theme.Dim : Theme.Faint,
                    new Rectangle(textX, rect.Y + Px(20), textW, Px(18)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
            }
        }

        private void DrawCheckGlyph(Graphics g, Rectangle rect, Color color)
        {
            using (Pen pen = new Pen(color, Math.Max(1.6f, S * 1.8f)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                float x = rect.X + rect.Width * 0.24f;
                float y = rect.Y + rect.Height * 0.53f;
                g.DrawLine(pen, x, y, x + rect.Width * 0.19f, y + rect.Height * 0.2f);
                g.DrawLine(pen, x + rect.Width * 0.19f, y + rect.Height * 0.2f,
                    rect.X + rect.Width * 0.76f, rect.Y + rect.Height * 0.29f);
            }
        }

        protected void DrawLink(Graphics g, string tag, Rectangle rect, string text, Action action)
        {
            bool hover = _hoverTag == tag;
            Color color = hover ? Theme.AccentHover : Theme.Accent;
            Txt(g, text, Theme.F(9.5f), color, rect,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            if (hover)
            {
                Size size = TextRenderer.MeasureText(text, Theme.F(9.5f));
                using (Pen pen = new Pen(color, 1f))
                    g.DrawLine(pen, rect.X, rect.Y + rect.Height / 2 + Px(8), rect.X + size.Width, rect.Y + rect.Height / 2 + Px(8));
            }
            AddHit(tag, rect, action, true);
        }

        protected void DrawCard(Graphics g, Rectangle rect, Color fill, Color border)
        {
            Theme.FillRound(g, rect, Px(10), fill);
            if (border != Color.Transparent)
                Theme.StrokeRound(g, rect, Px(10), border, Math.Max(1f, S));
        }

        protected void DrawProgress(Graphics g, Rectangle rect, int percent)
        {
            if (percent < 0) percent = 0;
            if (percent > 100) percent = 100;
            Theme.FillRound(g, rect, rect.Height / 2f, Theme.Border);
            int width = (int)(rect.Width * percent / 100f);
            if (width > 1)
            {
                Rectangle fill = new Rectangle(rect.X, rect.Y, width, rect.Height);
                Theme.FillRound(g, fill, rect.Height / 2f, Theme.Accent);
            }
        }

        protected void DrawInputFrame(Graphics g, Rectangle rect, TextBox box, string placeholder)
        {
            bool focus = box != null && box.Focused && !box.ReadOnly;
            Color fill = focus ? Theme.InputBgFocus : (box != null && box.ReadOnly ? Theme.InputDisabled : Theme.InputBg);
            Color border = focus ? Theme.Accent : Theme.Border;
            Theme.FillRound(g, rect, Px(8), fill);
            Theme.StrokeRound(g, rect, Px(8), border, Math.Max(1f, S));

            if (box != null && box.Text.Length == 0 && placeholder != null && !focus)
            {
                Txt(g, placeholder, Theme.F(9.5f), Theme.Faint,
                    new Rectangle(rect.X + Px(14), rect.Y, rect.Width - Px(28), rect.Height),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
            }
        }

        protected void LayoutInput(TextBox box, Rectangle frame)
        {
            if (box == null) return;
            box.Font = Theme.F(10.5f);
            box.BackColor = box.ReadOnly ? Theme.InputDisabled : (box.Focused ? Theme.InputBgFocus : Theme.InputBg);
            box.ForeColor = box.ReadOnly ? Theme.Faint : Theme.Text;
            box.Bounds = new Rectangle(frame.X + Px(14), frame.Y + (frame.Height - Px(26)) / 2,
                frame.Width - Px(28), Px(26));
        }

        private TextBox CreateInput()
        {
            TextBox box = new TextBox();
            box.BorderStyle = BorderStyle.None;
            box.AutoSize = false;
            box.BackColor = Theme.InputBg;
            box.ForeColor = Theme.Text;
            box.Font = Theme.F(10.5f);
            box.Height = Px(26);
            box.Visible = false;
            box.TextChanged += delegate { Invalidate(); };
            box.GotFocus += delegate { Invalidate(); };
            box.LostFocus += delegate { Invalidate(); };
            box.KeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.Enter)
                {
                    e.SuppressKeyPress = true;
                    OnPrimary();
                }
                else if (e.KeyCode == Keys.Escape)
                {
                    e.SuppressKeyPress = true;
                    TryClose();
                }
            };
            Controls.Add(box);
            return box;
        }

        protected void SetInputVisible(TextBox box, bool visible)
        {
            if (box == null) return;
            if (box.Visible != visible) box.Visible = visible;
        }

        protected void AddHit(string tag, Rectangle rect, Action action, bool enabled)
        {
            HitArea hit = new HitArea();
            hit.Tag = tag;
            hit.Rect = rect;
            hit.Action = action;
            hit.Enabled = enabled;
            _hits.Add(hit);
        }

        private HitArea HitAt(Point point)
        {
            for (int i = _hits.Count - 1; i >= 0; i--)
            {
                if (_hits[i].Rect.Contains(point)) return _hits[i];
            }
            return null;
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            HitArea hit = HitAt(e.Location);
            string tag = (hit != null && hit.Enabled) ? hit.Tag : null;
            Cursor cursor = (hit != null && hit.Enabled) ? Cursors.Hand : Cursors.Default;
            if (Cursor != cursor) Cursor = cursor;
            if (tag != _hoverTag)
            {
                _hoverTag = tag;
                Invalidate();
            }
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            base.OnMouseLeave(e);
            if (_hoverTag != null)
            {
                _hoverTag = null;
                Invalidate();
            }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (e.Button != MouseButtons.Left) return;
            HitArea hit = HitAt(e.Location);
            if (hit != null)
            {
                _pressedTag = hit.Tag;
                Invalidate();
                return;
            }
            if (e.Y < Px(TitleHeight))
                Native.DragWindow(Handle);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            if (e.Button != MouseButtons.Left) return;
            HitArea hit = HitAt(e.Location);
            string pressed = _pressedTag;
            _pressedTag = null;
            if (hit != null && hit.Enabled && hit.Tag == pressed)
            {
                try { hit.Action(); }
                catch (Exception ex)
                {
                    SetupLog.Error("界面操作失败", ex);
                    DarkDialog.Error(this, "操作失败", ex.Message);
                }
            }
            Invalidate();
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (e.KeyCode == Keys.Enter)
            {
                e.SuppressKeyPress = true;
                OnPrimary();
            }
            else if (e.KeyCode == Keys.Escape)
            {
                e.SuppressKeyPress = true;
                TryClose();
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (e.CloseReason == CloseReason.UserClosing && !CanClose())
            {
                e.Cancel = true;
                return;
            }
            base.OnFormClosing(e);
        }

        protected void TryClose()
        {
            if (CanClose()) Close();
        }

        protected void Txt(Graphics g, string text, Font font, Color color, Rectangle rect, TextFormatFlags flags)
        {
            TextRenderer.DrawText(g, text, font, rect, color, flags | TextFormatFlags.NoPadding);
        }
    }
}
