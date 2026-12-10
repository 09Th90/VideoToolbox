// @version 4.22.5

using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Windows.Forms;

namespace VideoToolbox.Setup
{
    /// <summary>深色模态对话框，替代系统 MessageBox，保证安装向导视觉一致。</summary>
    internal sealed class DarkDialog : Form
    {
        private enum DialogKind
        {
            Info,
            Warning,
            Error,
            Question
        }

        private sealed class Hit
        {
            public string Tag;
            public Rectangle Rect;
            public Action Action;
        }

        private readonly string _title;
        private readonly string _message;
        private readonly string _primaryText;
        private readonly string _cancelText;
        private readonly DialogKind _kind;
        private readonly bool _danger;
        private readonly int _designHeight;
        private readonly System.Collections.Generic.List<Hit> _hits = new System.Collections.Generic.List<Hit>();
        private string _hover;
        private string _pressed;
        private bool _result;

        private DarkDialog(string title, string message, string primaryText, string cancelText,
            DialogKind kind, bool danger)
        {
            _title = title;
            _message = message;
            _primaryText = primaryText;
            _cancelText = cancelText;
            _kind = kind;
            _danger = danger;

            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            AutoScaleMode = AutoScaleMode.None;
            BackColor = Theme.Bg;
            KeyPreview = true;
            DoubleBuffered = true;

            Theme.Scale = 1f;
            int messageHeight = MeasureMessage();
            _designHeight = 44 + 26 + messageHeight + 26 + 40 + 24;
            if (_designHeight < 208) _designHeight = 208;
            ClientSize = new Size(480, _designHeight);
        }

        private int MeasureMessage()
        {
            using (Graphics g = CreateGraphics())
            {
                Size size = TextRenderer.MeasureText(g, _message, Theme.F(9.5f),
                    new Size(480 - 100, 1200), TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);
                return Math.Max(54, size.Height + 8);
            }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ClassStyle |= 0x20000;
                return cp;
            }
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            Theme.Scale = DeviceDpi / 96f;
            ClientSize = new Size(Theme.Pxi(480), Theme.Pxi(_designHeight));
            Native.EnableRoundedCorners(Handle);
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

            int width = Width;
            int titleH = Theme.Pxi(44);
            using (SolidBrush b = new SolidBrush(Theme.Sidebar))
                g.FillRectangle(b, 0, 0, width, titleH);
            using (Pen line = new Pen(Theme.Border, 1f))
                g.DrawLine(line, 0, titleH - 1, width, titleH - 1);

            Rectangle logo = new Rectangle(Theme.Pxi(18), Theme.Pxi(12), Theme.Pxi(20), Theme.Pxi(20));
            Theme.DrawLogo(g, logo);
            TextRenderer.DrawText(g, _title, Theme.F(9.5f, FontStyle.Bold),
                new Rectangle(Theme.Pxi(46), 0, width - Theme.Pxi(100), titleH), Theme.Text,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            int closeSize = Theme.Pxi(40);
            Rectangle close = new Rectangle(width - closeSize, 0, closeSize, titleH);
            if (_hover == "close")
                using (SolidBrush b = new SolidBrush(Theme.DangerSoft)) g.FillRectangle(b, close);
            using (Pen pen = new Pen(Theme.Dim, Math.Max(1f, Theme.Scale * 1.2f)))
            {
                int cx = close.Left + close.Width / 2;
                int cy = close.Top + close.Height / 2;
                int r = Theme.Pxi(4);
                g.DrawLine(pen, cx - r, cy - r, cx + r, cy + r);
                g.DrawLine(pen, cx + r, cy - r, cx - r, cy + r);
            }
            _hits.Add(MakeHit("close", close, delegate { DialogResult = DialogResult.Cancel; Close(); }));

            int iconX = Theme.Pxi(26);
            int iconY = titleH + Theme.Pxi(28);
            int iconS = Theme.Pxi(38);
            DrawKindIcon(g, new Rectangle(iconX, iconY, iconS, iconS));

            int messageX = Theme.Pxi(80);
            int messageY = titleH + Theme.Pxi(24);
            int messageW = width - messageX - Theme.Pxi(28);
            int messageH = Height - messageY - Theme.Pxi(90);
            TextRenderer.DrawText(g, _message, Theme.F(9.5f),
                new Rectangle(messageX, messageY, messageW, messageH), Theme.Text,
                TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);

            int btnH = Theme.Pxi(36);
            int btnY = Height - Theme.Pxi(24) - btnH;
            int primaryW = Theme.Pxi(104);
            int cancelW = Theme.Pxi(88);
            Rectangle primary = new Rectangle(width - Theme.Pxi(24) - primaryW, btnY, primaryW, btnH);
            Rectangle cancel = new Rectangle(primary.Left - Theme.Pxi(10) - cancelW, btnY, cancelW, btnH);

            if (_cancelText != null)
            {
                DrawDialogButton(g, cancel, _cancelText, false, false);
                _hits.Add(MakeHit("cancel", cancel, delegate { _result = false; DialogResult = DialogResult.Cancel; Close(); }));
            }
            DrawDialogButton(g, primary, _primaryText, true, _danger);
            _hits.Add(MakeHit("primary", primary, delegate { _result = true; DialogResult = DialogResult.OK; Close(); }));

            using (Pen border = new Pen(Theme.Border, 1f))
                g.DrawRectangle(border, 0, 0, Width - 1, Height - 1);
        }

        private void DrawKindIcon(Graphics g, Rectangle rect)
        {
            Color color;
            string glyph;
            if (_kind == DialogKind.Error) { color = Theme.Danger; glyph = "!"; }
            else if (_kind == DialogKind.Warning) { color = Theme.Warn; glyph = "!"; }
            else if (_kind == DialogKind.Question) { color = Theme.Accent; glyph = "?"; }
            else { color = Theme.Accent; glyph = "i"; }

            Theme.FillRound(g, rect, rect.Width / 2f, Color.FromArgb(30, color));
            Theme.StrokeRound(g, rect, rect.Width / 2f, color, Math.Max(1.4f, Theme.Scale * 1.6f));
            TextRenderer.DrawText(g, glyph, Theme.F(15f, FontStyle.Bold), rect, color,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
        }

        private void DrawDialogButton(Graphics g, Rectangle rect, string text, bool primary, bool danger)
        {
            string tag = primary ? "primary" : "cancel";
            bool hover = _hover == tag;
            bool pressed = _pressed == tag;
            Color fill;
            Color fore;
            Color border;

            if (primary && danger)
            {
                fill = pressed ? Color.FromArgb(196, 72, 72) : (hover ? Theme.DangerHover : Theme.Danger);
                fore = Color.White;
                border = fill;
            }
            else if (primary)
            {
                fill = pressed ? Theme.AccentPressed : (hover ? Theme.AccentHover : Theme.Accent);
                fore = Theme.AccentInk;
                border = fill;
            }
            else
            {
                fill = pressed ? Theme.CardPressed : (hover ? Theme.CardHover : Theme.Card);
                fore = Theme.Text;
                border = hover ? Theme.BorderHover : Theme.Border;
            }

            Theme.FillRound(g, rect, Theme.Pxi(8), fill);
            Theme.StrokeRound(g, rect, Theme.Pxi(8), border, Math.Max(1f, Theme.Scale));
            TextRenderer.DrawText(g, text, Theme.F(9.5f, primary ? FontStyle.Bold : FontStyle.Regular), rect, fore,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
        }

        private Hit MakeHit(string tag, Rectangle rect, Action action)
        {
            Hit hit = new Hit();
            hit.Tag = tag;
            hit.Rect = rect;
            hit.Action = action;
            return hit;
        }

        private Hit HitAt(Point p)
        {
            for (int i = _hits.Count - 1; i >= 0; i--)
                if (_hits[i].Rect.Contains(p)) return _hits[i];
            return null;
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            base.OnMouseMove(e);
            Hit hit = HitAt(e.Location);
            string tag = hit != null ? hit.Tag : null;
            Cursor = hit != null ? Cursors.Hand : Cursors.Default;
            if (tag != _hover) { _hover = tag; Invalidate(); }
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            Hit hit = HitAt(e.Location);
            if (hit != null) { _pressed = hit.Tag; Invalidate(); return; }
            if (e.Y < Theme.Pxi(44)) Native.DragWindow(Handle);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            base.OnMouseUp(e);
            Hit hit = HitAt(e.Location);
            string pressed = _pressed;
            _pressed = null;
            if (hit != null && hit.Tag == pressed) hit.Action();
            Invalidate();
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (e.KeyCode == Keys.Enter)
            {
                e.SuppressKeyPress = true;
                _result = true;
                DialogResult = DialogResult.OK;
                Close();
            }
            else if (e.KeyCode == Keys.Escape)
            {
                e.SuppressKeyPress = true;
                _result = false;
                DialogResult = DialogResult.Cancel;
                Close();
            }
        }

        public static void Info(IWin32Window owner, string title, string message)
        {
            using (DarkDialog dialog = new DarkDialog(title, message, "知道了", null, DialogKind.Info, false))
                dialog.ShowDialog(owner);
        }

        public static void Error(IWin32Window owner, string title, string message)
        {
            using (DarkDialog dialog = new DarkDialog(title, message, "知道了", null, DialogKind.Error, false))
                dialog.ShowDialog(owner);
        }

        public static bool Confirm(IWin32Window owner, string title, string message)
        {
            return Confirm(owner, title, message, "确定", "取消", false);
        }

        public static bool Confirm(IWin32Window owner, string title, string message,
            string primaryText, string cancelText, bool danger)
        {
            using (DarkDialog dialog = new DarkDialog(title, message, primaryText, cancelText,
                DialogKind.Question, danger))
            {
                dialog.ShowDialog(owner);
                return dialog._result;
            }
        }
    }
}
