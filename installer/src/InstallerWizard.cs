// @version 4.22.5

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace VideoToolbox.Setup
{
    /// <summary>安装向导：欢迎 → 位置 → 选项 → 进度 → 完成。</summary>
    internal sealed class InstallerWizard : WizardForm, IInstallProgress
    {
        private const int PageWelcome = 0;
        private const int PageDirectory = 1;
        private const int PageOptions = 2;
        private const int PageProgress = 3;
        private const int PageFinish = 4;

        private readonly InstallOptions _options = new InstallOptions();
        private readonly InstalledInfo _installed;
        private readonly PayloadInfo _payload;
        private readonly List<EngineCandidate> _engines;

        private string _installDir;
        private bool _desktopShortcut = true;
        private bool _startMenuShortcut = true;
        private bool _launchAfter = true;
        private bool _linkEngine;
        private string _engineRoot = string.Empty;

        private bool _installing;
        private bool _cancelRequested;
        private string _stageText = "准备安装";
        private string _detail = string.Empty;
        private int _stageIndex;
        private int _percent;
        private volatile bool _progressDirty;
        private string _error = string.Empty;
        private string _warning = string.Empty;
        private string _installLogPath = string.Empty;
        private DateTime _startedAt;
        private Thread _worker;
        private System.Windows.Forms.Timer _uiTimer;
        private readonly List<string> _log = new List<string>();
        private readonly object _logGate = new object();

        public InstallerWizard(string initialDir)
        {
            _installed = RegistryOps.ReadInstalled();
            try
            {
                _payload = Payload.Read(Application.ExecutablePath);
            }
            catch
            {
                _payload = null;
            }
            _engines = EngineLink.Detect(AppDomain.CurrentDomain.BaseDirectory);

            string requested = FileOps.NormalizeDir(initialDir);
            _installDir = requested.Length > 0 ? requested : PathDefaults.DefaultInstallDir();

            // 载荷自带引擎时默认不建联接；用户仍可勾选改用外置引擎。
            if (_engines.Count > 0 && (_payload == null || !_payload.HasBundledEngine))
            {
                _linkEngine = true;
                _engineRoot = _engines[0].Path;
            }

            _installLogPath = SetupLog.Path;
            _uiTimer = new System.Windows.Forms.Timer();
            _uiTimer.Interval = 120;
            _uiTimer.Tick += delegate
            {
                if (_installing || _progressDirty)
                {
                    _progressDirty = false;
                    Invalidate();
                }
            };
            _uiTimer.Start();

            SetupLog.SetSink(delegate(string line) { AddLog(line); });
        }

        protected override string PageTitle
        {
            get
            {
                switch (PageIndex)
                {
                    case PageDirectory: return "选择安装位置";
                    case PageOptions: return "安装选项";
                    case PageProgress: return "正在安装";
                    case PageFinish: return "安装完成";
                    default: return "欢迎使用视频工具箱";
                }
            }
        }

        protected override string PageSubtitle
        {
            get
            {
                switch (PageIndex)
                {
                    case PageDirectory: return "选择程序安装位置。安装器不会删除目录中的用户文件。";
                    case PageOptions: return "按需选择快捷方式，并可关联本机已有的 Python 引擎。";
                    case PageProgress: return "正在写入程序文件，请勿关闭窗口。";
                    case PageFinish: return "视频工具箱已经可以使用。";
                    default: return "几分钟完成安装，保留原有配置与用户数据。";
                }
            }
        }

        protected override string[] Steps
        {
            get { return new string[] { "欢迎", "安装位置", "安装选项", "安装", "完成" }; }
        }

        protected override int StepForPage
        {
            get { return PageIndex; }
        }

        protected override string PrimaryText
        {
            get
            {
                if (PageIndex == PageWelcome) return "开始安装";
                if (PageIndex == PageDirectory || PageIndex == PageOptions) return "继续";
                if (PageIndex == PageProgress) return _installing ? "正在安装…" : "重试";
                return "完成";
            }
        }

        protected override string SecondaryText
        {
            get { return PageIndex == PageProgress ? "退出" : "上一步"; }
        }

        protected override bool PrimaryEnabled
        {
            get
            {
                if (PageIndex == PageProgress) return !_installing && _error.Length > 0;
                return true;
            }
        }

        protected override bool ShowBack
        {
            get
            {
                if (PageIndex == PageProgress) return !_installing && _error.Length > 0;
                return PageIndex == PageDirectory || PageIndex == PageOptions;
            }
        }

        protected override bool ShowCancel
        {
            get { return PageIndex != PageProgress && PageIndex != PageFinish; }
        }

        protected override bool Busy
        {
            get { return _installing; }
        }

        protected override string FooterLeft
        {
            get
            {
                if (PageIndex == PageFinish) return "安装位置：" + _installDir;
                return BuildInfo.ProductName + "  " + BuildInfo.Edition + "  ·  自研安装程序";
            }
        }

        protected override bool CanClose()
        {
            if (_installing) return false;
            if (PageIndex == PageFinish) return true;
            if (PageIndex == PageProgress && _error.Length > 0)
                return DarkDialog.Confirm(this, "退出安装", "安装尚未完成，确定要退出吗？", "退出", "返回", false);
            return DarkDialog.Confirm(this, "退出安装", "确定要退出安装吗？", "退出", "继续安装", false);
        }

        protected override void OnPageChanged(int oldPage, int newPage)
        {
            if (newPage == PageDirectory)
            {
                PrimaryBox.Text = _installDir;
                PrimaryBox.SelectAll();
                PrimaryBox.Focus();
            }
            else if (newPage == PageOptions)
            {
                SecondaryBox.Text = _engineRoot;
                SecondaryBox.ReadOnly = !_linkEngine;
            }
            UpdateInputs();
        }

        protected override void UpdateInputs()
        {
            bool dirPage = PageIndex == PageDirectory;
            SetInputVisible(PrimaryBox, dirPage);
            bool enginePage = PageIndex == PageOptions;
            SetInputVisible(SecondaryBox, enginePage);

            if (dirPage)
            {
                Rectangle frame = DirectoryFrame();
                LayoutInput(PrimaryBox, frame);
                PrimaryBox.BackColor = Theme.InputBg;
                PrimaryBox.ForeColor = Theme.Text;
                PrimaryBox.ReadOnly = false;
            }

            if (enginePage)
            {
                Rectangle frame = EngineFrame();
                SecondaryBox.ReadOnly = !_linkEngine;
                LayoutInput(SecondaryBox, frame);
            }
        }

        private Rectangle DirectoryFrame()
        {
            Rectangle body = BodyRect;
            return new Rectangle(body.X, body.Y + Px(24), body.Width - Px(100), Px(44));
        }

        private Rectangle EngineFrame()
        {
            Rectangle body = BodyRect;
            return new Rectangle(body.X, body.Y + Px(244), body.Width - Px(100), Px(40));
        }

        protected override void PaintPage(Graphics g, Rectangle body)
        {
            if (PageIndex == PageWelcome) PaintWelcome(g, body);
            else if (PageIndex == PageDirectory) PaintDirectory(g, body);
            else if (PageIndex == PageOptions) PaintOptions(g, body);
            else if (PageIndex == PageProgress) PaintProgress(g, body);
            else PaintFinish(g, body);
        }

        // ---------------- 欢迎页 ----------------

        private void PaintWelcome(Graphics g, Rectangle body)
        {
            Rectangle logo = new Rectangle(body.X, body.Y, Px(56), Px(56));
            Theme.DrawLogo(g, logo);

            Txt(g, "字幕 · 媒体 · 编辑 · 直播", Theme.F(16f, FontStyle.Bold), Theme.Text,
                new Rectangle(body.X + Px(72), body.Y + Px(2), body.Width - Px(72), Px(28)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, "一站式桌面工作台  ·  " + BuildInfo.Edition + " v" + BuildInfo.Version,
                Theme.F(9f), Theme.Dim,
                new Rectangle(body.X + Px(72), body.Y + Px(30), body.Width - Px(72), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            int featureTop = body.Y + Px(78);
            DrawFeature(g, body.X, featureTop, 0, "字幕工作台", "转录、翻译、校准，时间轴逐字节保持不动");
            DrawFeature(g, body.X, featureTop + Px(58), 1, "媒体处理", "下载、合并、分割，调用本机媒体引擎");
            DrawFeature(g, body.X, featureTop + Px(116), 2, "实时字幕与编辑", "悬浮字幕、播放器、流水线工作台");

            Rectangle info = new Rectangle(body.X, body.Bottom - Px(52), body.Width, Px(52));
            DrawCard(g, info, Color.FromArgb(29, 33, 38), Theme.Border);
            DrawShield(g, new Rectangle(info.X + Px(14), info.Y + Px(14), Px(24), Px(24)));
            Txt(g, "自研安装程序 · 仅使用 Windows 系统组件", Theme.F(9f, FontStyle.Bold), Theme.Text,
                new Rectangle(info.X + Px(48), info.Y + Px(7), info.Width - Px(60), Px(20)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, "为当前用户安装，无需管理员权限；不写入系统目录、不修改系统环境变量。",
                Theme.F(8.5f), Theme.Dim,
                new Rectangle(info.X + Px(48), info.Y + Px(26), info.Width - Px(60), Px(18)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
        }

        private void DrawFeature(Graphics g, int x, int y, int kind, string title, string description)
        {
            Rectangle tile = new Rectangle(x, y, Px(38), Px(38));
            Color tint;
            if (kind == 0) tint = Theme.Accent;
            else if (kind == 1) tint = Color.FromArgb(86, 156, 255);
            else tint = Color.FromArgb(214, 160, 82);
            Theme.FillRound(g, tile, Px(9), Color.FromArgb(24, tint));
            DrawFeatureGlyph(g, tile, kind, tint);

            Txt(g, title, Theme.F(10f, FontStyle.Bold), Theme.Text,
                new Rectangle(x + Px(52), y - Px(1), Px(440), Px(21)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, description, Theme.F(8.5f), Theme.Dim,
                new Rectangle(x + Px(52), y + Px(20), Px(470), Px(18)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
        }

        private void DrawFeatureGlyph(Graphics g, Rectangle tile, int kind, Color color)
        {
            float cx = tile.X + tile.Width / 2f;
            float cy = tile.Y + tile.Height / 2f;
            using (Pen pen = new Pen(color, Math.Max(1.4f, S * 1.5f)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                if (kind == 0)
                {
                    g.DrawLine(pen, cx - Px(8), cy - Px(6), cx + Px(8), cy - Px(6));
                    g.DrawLine(pen, cx - Px(8), cy, cx + Px(4), cy);
                    g.DrawLine(pen, cx - Px(8), cy + Px(6), cx + Px(6), cy + Px(6));
                }
                else if (kind == 1)
                {
                    Rectangle rect = new Rectangle((int)(cx - Px(8)), (int)(cy - Px(7)), Px(16), Px(14));
                    Theme.StrokeRound(g, rect, Px(3), color, Math.Max(1.4f, S * 1.5f));
                    PointF[] tri = new PointF[]
                    {
                        new PointF(cx - Px(2), cy - Px(4)),
                        new PointF(cx - Px(2), cy + Px(4)),
                        new PointF(cx + Px(5), cy)
                    };
                    using (SolidBrush brush = new SolidBrush(color)) g.FillPolygon(brush, tri);
                }
                else
                {
                    g.DrawEllipse(pen, cx - Px(2), cy - Px(2), Px(4), Px(4));
                    g.DrawArc(pen, cx - Px(8), cy - Px(8), Px(16), Px(16), -55, 110);
                    g.DrawArc(pen, cx - Px(12), cy - Px(12), Px(24), Px(24), -45, 90);
                }
            }
        }

        private void DrawShield(Graphics g, Rectangle rect)
        {
            using (GraphicsPath path = new GraphicsPath())
            {
                path.AddLines(new PointF[]
                {
                    new PointF(rect.X + rect.Width / 2f, rect.Y + Px(2)),
                    new PointF(rect.Right - Px(3), rect.Y + Px(7)),
                    new PointF(rect.Right - Px(4), rect.Y + rect.Height * 0.62f),
                    new PointF(rect.X + rect.Width / 2f, rect.Bottom - Px(2)),
                    new PointF(rect.X + Px(4), rect.Y + rect.Height * 0.62f),
                    new PointF(rect.X + Px(3), rect.Y + Px(7))
                });
                path.CloseFigure();
                using (SolidBrush brush = new SolidBrush(Color.FromArgb(34, Theme.Accent))) g.FillPath(brush, path);
                using (Pen pen = new Pen(Theme.Accent, Math.Max(1.2f, S * 1.3f))) g.DrawPath(pen, path);
            }
            using (Pen pen = new Pen(Theme.Accent, Math.Max(1.4f, S * 1.5f)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                float x = rect.X + rect.Width * 0.34f;
                float y = rect.Y + rect.Height * 0.52f;
                g.DrawLine(pen, x, y, x + rect.Width * 0.14f, y + rect.Height * 0.14f);
                g.DrawLine(pen, x + rect.Width * 0.14f, y + rect.Height * 0.14f,
                    rect.X + rect.Width * 0.68f, rect.Y + rect.Height * 0.35f);
            }
        }

        // ---------------- 位置页 ----------------

        private void PaintDirectory(Graphics g, Rectangle body)
        {
            Txt(g, "安装目录", Theme.F(9f), Theme.Dim,
                new Rectangle(body.X, body.Y, body.Width, Px(20)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            Rectangle frame = DirectoryFrame();
            DrawInputFrame(g, frame, PrimaryBox, @"例如 D:\VideoToolbox TS");

            Rectangle browse = new Rectangle(frame.Right + Px(12), frame.Y, Px(88), frame.Height);
            DrawButton(g, "browseDir", browse, "浏览…", ButtonVisual.Secondary, true);
            AddHit("browseDir", browse, delegate { BrowseDirectory(); }, true);

            long need = _payload != null ? _payload.UncompressedBytes + 64L * 1024 * 1024 : 256L * 1024 * 1024;
            long free = FileOps.GetFreeBytes(PrimaryBox.Text);
            string space = free >= 0
                ? "目标磁盘可用 " + FileOps.FormatBytes(free) + "  ·  安装需要约 " + FileOps.FormatBytes(need)
                : "无法读取目标磁盘可用空间";
            Txt(g, space, Theme.F(8.5f), free >= 0 && free < need ? Theme.Warn : Theme.Dim,
                new Rectangle(body.X, frame.Bottom + Px(6), body.Width, Px(20)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            int cardTop = frame.Bottom + Px(34);
            string dir = FileOps.NormalizeDir(PrimaryBox.Text);
            if (IsPythonInstallDirectory(dir))
            {
                Rectangle card = new Rectangle(body.X, cardTop, body.Width, Px(66));
                DrawCard(g, card, Theme.DangerSoft, Color.FromArgb(96, 52, 54));
                Txt(g, "这是原 Python 版的安装目录", Theme.F(9.5f, FontStyle.Bold), Theme.Danger,
                    new Rectangle(card.X + Px(14), card.Y + Px(8), card.Width - Px(28), Px(20)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                Txt(g, "继续会覆盖原程序。请为 TypeScript 版选择一个新的目录。",
                    Theme.F(8.5f), Theme.Dim,
                    new Rectangle(card.X + Px(14), card.Y + Px(30), card.Width - Px(28), Px(24)),
                    TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);
            }
            else if (_installed.Exists)
            {
                Rectangle card = new Rectangle(body.X, cardTop, body.Width, Px(66));
                DrawCard(g, card, Theme.WarnSoft, Color.FromArgb(90, 74, 46));
                Txt(g, "检测到已安装版本 " + _installed.Version, Theme.F(9.5f, FontStyle.Bold), Theme.Warn,
                    new Rectangle(card.X + Px(14), card.Y + Px(8), card.Width - Px(28), Px(20)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                Txt(g, "继续安装将覆盖程序文件；配置、字幕与用户数据会保留。",
                    Theme.F(8.5f), Theme.Dim,
                    new Rectangle(card.X + Px(14), card.Y + Px(30), card.Width - Px(28), Px(24)),
                    TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);
            }
            else if (Directory.Exists(dir))
            {
                Rectangle card = new Rectangle(body.X, cardTop, body.Width, Px(58));
                DrawCard(g, card, Color.FromArgb(29, 33, 38), Theme.Border);
                Txt(g, "目录已存在，安装器会复用该目录", Theme.F(9f, FontStyle.Bold), Theme.Text,
                    new Rectangle(card.X + Px(14), card.Y + Px(8), card.Width - Px(28), Px(18)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                Txt(g, "与本次安装无关的文件不会被删除。", Theme.F(8.5f), Theme.Dim,
                    new Rectangle(card.X + Px(14), card.Y + Px(28), card.Width - Px(28), Px(18)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }

            if (FileOps.IsProtectedDirectory(dir))
            {
                Txt(g, "该目录受系统保护，需要管理员权限才能写入。", Theme.F(8.5f), Theme.Warn,
                    new Rectangle(body.X, body.Bottom - Px(40), body.Width, Px(20)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }
            else
            {
                Txt(g, "为当前用户安装，无需管理员权限；安装目录中的用户文件不会被删除。",
                    Theme.F(8.5f), Theme.Faint,
                    new Rectangle(body.X, body.Bottom - Px(40), body.Width, Px(20)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }
        }

        // ---------------- 选项页 ----------------

        private void PaintOptions(Graphics g, Rectangle body)
        {
            int rowH = 42;
            Rectangle row1 = new Rectangle(body.X, body.Y, body.Width, rowH);
            Rectangle row2 = new Rectangle(body.X, body.Y + rowH, body.Width, rowH);
            Rectangle row3 = new Rectangle(body.X, body.Y + rowH * 2, body.Width, rowH);
            DrawCheck(g, "desktop", row1, _desktopShortcut, "创建桌面快捷方式", null, true);
            DrawCheck(g, "startMenu", row2, _startMenuShortcut, "创建开始菜单快捷方式", null, true);
            DrawCheck(g, "launch", row3, _launchAfter, "安装完成后启动视频工具箱", null, true);
            AddHit("desktop", row1, delegate { _desktopShortcut = !_desktopShortcut; Invalidate(); }, true);
            AddHit("startMenu", row2, delegate { _startMenuShortcut = !_startMenuShortcut; Invalidate(); }, true);
            AddHit("launch", row3, delegate { _launchAfter = !_launchAfter; Invalidate(); }, true);

            int dividerY = body.Y + rowH * 3 + Px(12);
            using (Pen line = new Pen(Theme.Border, 1f))
                g.DrawLine(line, body.X, dividerY, body.Right, dividerY);

            Txt(g, "Python 引擎（可选）", Theme.F(10.5f, FontStyle.Bold), Theme.Text,
                new Rectangle(body.X, dividerY + Px(10), body.Width, Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, "字幕、媒体、实时字幕等能力由随包 Python 引擎提供，无需另装 Python。也可勾选下方选项改用本机已有引擎。",
                Theme.F(8.5f), Theme.Dim,
                new Rectangle(body.X, dividerY + Px(32), body.Width, Px(32)),
                TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);

            Rectangle engineRow = new Rectangle(body.X, dividerY + Px(68), body.Width, Px(30));
            DrawCheck(g, "engine", engineRow, _linkEngine, "改用本机已有的视频工具箱引擎（覆盖随包引擎）", null, true);
            AddHit("engine", engineRow, delegate
            {
                _linkEngine = !_linkEngine;
                SecondaryBox.ReadOnly = !_linkEngine;
                UpdateInputs();
                Invalidate();
            }, true);

            Rectangle frame = EngineFrame();
            DrawInputFrame(g, frame, SecondaryBox, @"选择包含 src\agent_cli.py 的引擎根目录");

            Rectangle browse = new Rectangle(frame.Right + Px(12), frame.Y, Px(88), frame.Height);
            DrawButton(g, "browseEngine", browse, "浏览…", ButtonVisual.Secondary, _linkEngine);
            AddHit("browseEngine", browse, delegate { BrowseEngine(); }, _linkEngine);

            string status;
            Color statusColor;
            if (!_linkEngine)
            {
                status = "未关联引擎：安装后仍可手动设置 VT_PYTHON_ROOT。";
                statusColor = Theme.Faint;
            }
            else if (EngineLink.IsEngineRoot(_engineRoot))
            {
                status = "已检测到引擎：" + _engineRoot;
                statusColor = Theme.Accent;
            }
            else
            {
                status = "未找到 src\\agent_cli.py，请选择有效的引擎根目录。";
                statusColor = Theme.Warn;
            }
            Txt(g, status, Theme.F(8.5f), statusColor,
                new Rectangle(body.X, frame.Bottom + Px(8), body.Width, Px(20)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
        }

        // ---------------- 进度页 ----------------

        private void PaintProgress(Graphics g, Rectangle body)
        {
            if (_error.Length > 0 && !_installing)
            {
                Rectangle card = new Rectangle(body.X, body.Y, body.Width, Px(150));
                DrawCard(g, card, Theme.DangerSoft, Color.FromArgb(96, 52, 54));
                Txt(g, "安装未完成", Theme.F(14f, FontStyle.Bold), Theme.Danger,
                    new Rectangle(card.X + Px(18), card.Y + Px(14), card.Width - Px(36), Px(28)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                Txt(g, _error, Theme.F(9f), Theme.Dim,
                    new Rectangle(card.X + Px(18), card.Y + Px(48), card.Width - Px(36), Px(72)),
                    TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);

                Rectangle logLink = new Rectangle(body.X, card.Bottom + Px(12), Px(140), Px(24));
                DrawLink(g, "openLog", logLink, "打开安装日志", delegate { OpenLog(); });
                Txt(g, "修复问题后可点击「重试」重新安装。", Theme.F(8.5f), Theme.Faint,
                    new Rectangle(body.X + Px(150), logLink.Y, body.Width - Px(150), Px(24)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                return;
            }

            Txt(g, _stageText, Theme.F(14f, FontStyle.Bold), Theme.Text,
                new Rectangle(body.X, body.Y, body.Width, Px(28)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, _detail, Theme.F(8.5f), Theme.Dim,
                new Rectangle(body.X, body.Y + Px(30), body.Width - Px(60), Px(20)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
            Txt(g, _percent + "%", Theme.F(9f, FontStyle.Bold), Theme.Accent,
                new Rectangle(body.Right - Px(56), body.Y + Px(24), Px(56), Px(28)),
                TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            Rectangle bar = new Rectangle(body.X, body.Y + Px(58), body.Width, Px(9));
            DrawProgress(g, bar, _percent);

            int stepTop = body.Y + Px(94);
            string[] labels = new string[] { "准备安装", "写入程序文件", "创建快捷方式", "关联 Python 引擎", "注册安装信息" };
            for (int i = 0; i < labels.Length; i++)
            {
                int y = stepTop + i * Px(28);
                bool done = i < _stageIndex || (_percent >= 100 && i <= _stageIndex);
                bool active = i == _stageIndex && _installing;
                Rectangle dot = new Rectangle(body.X + Px(2), y + Px(6), Px(14), Px(14));
                if (done)
                {
                    Theme.FillRound(g, dot, Px(7), Theme.Accent);
                    DrawSmallCheck(g, dot, Theme.AccentInk);
                }
                else if (active)
                {
                    Theme.FillRound(g, dot, Px(7), Color.FromArgb(70, Theme.Accent));
                    Theme.StrokeRound(g, dot, Px(7), Theme.Accent, Math.Max(1f, S));
                }
                else
                {
                    Theme.StrokeRound(g, dot, Px(7), Theme.Border, Math.Max(1f, S));
                }
                Color color = done || active ? Theme.Text : Theme.Faint;
                Txt(g, labels[i], Theme.F(9f, active ? FontStyle.Bold : FontStyle.Regular), color,
                    new Rectangle(dot.Right + Px(12), y, body.Width - Px(60), Px(26)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }

            Rectangle logBox = new Rectangle(body.X, body.Bottom - Px(80), body.Width, Px(80));
            DrawCard(g, logBox, Theme.LogBg, Theme.Border);
            string[] lines = SnapshotLog(4);
            for (int i = 0; i < lines.Length; i++)
            {
                Txt(g, lines[i], Theme.F(7.5f), i == lines.Length - 1 ? Theme.Dim : Theme.Faint,
                    new Rectangle(logBox.X + Px(12), logBox.Y + Px(8) + i * Px(16), logBox.Width - Px(24), Px(16)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
            }
        }

        private void DrawSmallCheck(Graphics g, Rectangle rect, Color color)
        {
            using (Pen pen = new Pen(color, Math.Max(1.2f, S * 1.3f)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                float x = rect.X + rect.Width * 0.24f;
                float y = rect.Y + rect.Height * 0.54f;
                g.DrawLine(pen, x, y, x + rect.Width * 0.18f, y + rect.Height * 0.2f);
                g.DrawLine(pen, x + rect.Width * 0.18f, y + rect.Height * 0.2f,
                    rect.X + rect.Width * 0.74f, rect.Y + rect.Height * 0.3f);
            }
        }

        // ---------------- 完成页 ----------------

        private void PaintFinish(Graphics g, Rectangle body)
        {
            Rectangle circle = new Rectangle(body.X, body.Y, Px(56), Px(56));
            Theme.FillRound(g, circle, Px(28), Color.FromArgb(40, Theme.Accent));
            using (Pen pen = new Pen(Theme.Accent, Math.Max(2f, S * 2.2f)))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                g.DrawLine(pen, circle.X + Px(15), circle.Y + Px(29), circle.X + Px(24), circle.Y + Px(38));
                g.DrawLine(pen, circle.X + Px(24), circle.Y + Px(38), circle.X + Px(42), circle.Y + Px(18));
            }

            Txt(g, "视频工具箱 " + BuildInfo.Version + " 已安装", Theme.F(20f, FontStyle.Bold), Theme.Text,
                new Rectangle(circle.Right + Px(20), body.Y + Px(4), body.Width - Px(76), Px(34)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, "安装位置：" + _installDir, Theme.F(9f), Theme.Dim,
                new Rectangle(circle.Right + Px(20), body.Y + Px(34), body.Width - Px(76), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);

            int infoTop = body.Y + Px(92);
            DrawInfoRow(g, infoTop, "版本", BuildInfo.Version + "  ·  " + BuildInfo.Edition);
            DrawInfoRow(g, infoTop + Px(30), "引擎",
                _linkEngine && EngineLink.IsEngineRoot(_engineRoot) ? "已关联  " + _engineRoot : "未关联（可在设置中配置）");
            DrawInfoRow(g, infoTop + Px(60), "快捷方式",
                (_desktopShortcut ? "桌面  " : "") + (_startMenuShortcut ? "开始菜单" : ""));
            if (_desktopShortcut == false && _startMenuShortcut == false) DrawInfoRow(g, infoTop + Px(60), "快捷方式", "未创建");

            if (_warning.Length > 0)
            {
                Rectangle warn = new Rectangle(body.X, infoTop + Px(96), body.Width, Px(58));
                DrawCard(g, warn, Theme.WarnSoft, Color.FromArgb(90, 74, 46));
                Txt(g, "提示：" + _warning, Theme.F(8.5f), Theme.Warn,
                    new Rectangle(warn.X + Px(14), warn.Y + Px(8), warn.Width - Px(28), warn.Height - Px(16)),
                    TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);
            }

            Rectangle launchRow = new Rectangle(body.X, body.Bottom - Px(42), Px(230), Px(30));
            DrawCheck(g, "launchFinish", launchRow, _launchAfter, "立即启动视频工具箱", null, true);
            AddHit("launchFinish", launchRow, delegate { _launchAfter = !_launchAfter; Invalidate(); }, true);

            Rectangle openLink = new Rectangle(body.Right - Px(120), body.Bottom - Px(38), Px(120), Px(24));
            DrawLink(g, "openDir", openLink, "打开安装目录", delegate { OpenInstallDir(); });
        }

        private void DrawInfoRow(Graphics g, int y, string label, string value)
        {
            Rectangle body = BodyRect;
            Txt(g, label, Theme.F(8.5f), Theme.Faint,
                new Rectangle(body.X, y, Px(56), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, value, Theme.F(9f), Theme.Text,
                new Rectangle(body.X + Px(60), y, body.Width - Px(60), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
        }

        // ---------------- 导航与业务 ----------------

        protected override void OnPrimary()
        {
            if (PageIndex == PageWelcome)
            {
                GoToPage(PageDirectory);
                return;
            }
            if (PageIndex == PageDirectory)
            {
                if (!ValidateDirectory()) return;
                GoToPage(PageOptions);
                return;
            }
            if (PageIndex == PageOptions)
            {
                if (!ValidateEngine()) return;
                _installDir = FileOps.NormalizeDir(PrimaryBox.Text);
                _options.InstallDir = _installDir;
                _options.DesktopShortcut = _desktopShortcut;
                _options.StartMenuShortcut = _startMenuShortcut;
                _options.LinkEngine = _linkEngine;
                _options.EngineRoot = _engineRoot;
                _options.Elevated = ProcessGuard.IsElevated;
                StartInstall();
                return;
            }
            if (PageIndex == PageProgress)
            {
                if (!_installing && _error.Length > 0)
                {
                    _error = string.Empty;
                    StartInstall();
                }
                return;
            }
            FinishInstall();
        }

        protected override void OnSecondary()
        {
            if (PageIndex == PageProgress && !_installing && _error.Length > 0)
            {
                Close();
                return;
            }
            if (PageIndex > 0) GoToPage(PageIndex - 1);
        }

        private void BrowseDirectory()
        {
            using (FolderBrowserDialog dialog = new FolderBrowserDialog())
            {
                dialog.Description = "选择视频工具箱的安装目录";
                dialog.ShowNewFolderButton = true;
                string current = FileOps.NormalizeDir(PrimaryBox.Text);
                if (Directory.Exists(current)) dialog.SelectedPath = current;
                if (dialog.ShowDialog(this) == DialogResult.OK)
                {
                    PrimaryBox.Text = dialog.SelectedPath;
                    PrimaryBox.Focus();
                    PrimaryBox.SelectAll();
                    Invalidate();
                }
            }
        }

        private void BrowseEngine()
        {
            using (FolderBrowserDialog dialog = new FolderBrowserDialog())
            {
                dialog.Description = "选择包含 src\\agent_cli.py 的视频工具箱 Python 引擎根目录";
                dialog.ShowNewFolderButton = false;
                if (Directory.Exists(_engineRoot)) dialog.SelectedPath = _engineRoot;
                if (dialog.ShowDialog(this) == DialogResult.OK)
                {
                    _engineRoot = dialog.SelectedPath;
                    SecondaryBox.Text = _engineRoot;
                    Invalidate();
                }
            }
        }

        private bool ValidateDirectory()
        {
            string dir = FileOps.NormalizeDir(PrimaryBox.Text);
            if (dir.Length == 0)
            {
                DarkDialog.Error(this, "安装目录无效", "请输入一个有效的安装目录。");
                return false;
            }
            if (FileOps.IsRootDirectory(dir))
            {
                DarkDialog.Error(this, "安装目录无效", "不能直接安装到磁盘根目录，请选择子目录。");
                return false;
            }
            if (IsPythonInstallDirectory(dir))
            {
                DarkDialog.Error(this, "目录冲突", "该目录是原 Python 版视频工具箱的安装目录。\n\n" +
                    "继续安装会覆盖原程序。请为 TypeScript 版选择一个新的目录，例如 " + PathDefaults.DefaultInstallDir() + "。");
                return false;
            }
            if (!FileOps.CanWriteDirectory(dir))
            {
                if (!ProcessGuard.IsElevated)
                {
                    bool elevate = DarkDialog.Confirm(this, "需要管理员权限",
                        "当前用户无法写入该目录。\n\n可以以管理员身份重新启动安装程序，或返回选择其他目录。",
                        "以管理员身份重启", "返回修改", false);
                    if (elevate)
                    {
                        string args = "/DIR=\"" + dir + "\"";
                        if (ProcessGuard.RestartElevated(args)) Close();
                    }
                }
                else
                {
                    DarkDialog.Error(this, "无法写入目录", "安装程序无法写入该目录，请换一个位置。");
                }
                return false;
            }
            long free = FileOps.GetFreeBytes(dir);
            long need = (_payload != null ? _payload.UncompressedBytes : 0) + 64L * 1024 * 1024;
            if (free >= 0 && free < need)
            {
                DarkDialog.Error(this, "空间不足", "目标磁盘空间不足。\n\n需要约 " + FileOps.FormatBytes(need) +
                    "，当前可用 " + FileOps.FormatBytes(free) + "。");
                return false;
            }
            _installDir = dir;
            return true;
        }

        private bool ValidateEngine()
        {
            _engineRoot = FileOps.NormalizeDir(SecondaryBox.Text);
            if (!_linkEngine) return true;
            if (EngineLink.IsEngineRoot(_engineRoot))
            {
                if (FileOps.IsSubPath(_engineRoot, _installDir) || FileOps.PathEquals(_engineRoot, _installDir))
                {
                    DarkDialog.Error(this, "引擎目录无效", "不能把安装目录自身或其子目录作为引擎目录。");
                    return false;
                }
                return true;
            }
            bool skip = DarkDialog.Confirm(this, "未找到有效引擎",
                "所选目录中没有 src\\agent_cli.py。\n\n可以跳过引擎关联继续安装，安装后仍可在主程序中配置。",
                "跳过并继续", "返回修改", false);
            if (skip)
            {
                _linkEngine = false;
                SecondaryBox.ReadOnly = true;
                UpdateInputs();
                return true;
            }
            return false;
        }

        private void StartInstall()
        {
            _installing = true;
            _cancelRequested = false;
            _error = string.Empty;
            _warning = string.Empty;
            _percent = 0;
            _stageIndex = 0;
            _stageText = "准备安装";
            _detail = "正在准备安装环境";
            _startedAt = DateTime.Now;
            lock (_logGate) _log.Clear();
            GoToPage(PageProgress);
            Invalidate();

            _worker = new Thread(delegate()
            {
                InstallResult result = InstallEngine.Run(_options, this);
                Post(delegate { OnInstallDone(result); });
            });
            _worker.IsBackground = true;
            _worker.Name = "VideoToolboxInstaller";
            _worker.Start();
        }

        private void OnInstallDone(InstallResult result)
        {
            _installing = false;
            _percent = result.Success ? 100 : _percent;
            _warning = result.Warning ?? string.Empty;
            if (result.Success)
            {
                _stageIndex = 5;
                _stageText = "安装完成";
                _detail = "视频工具箱已就绪";
                _progressDirty = true;
                GoToPage(PageFinish);
            }
            else
            {
                _error = string.IsNullOrEmpty(result.Error) ? "未知错误，请查看安装日志。" : result.Error;
                _stageText = "安装未完成";
                _detail = "请查看日志后重试";
                _progressDirty = true;
                Invalidate();
            }
        }

        private void FinishInstall()
        {
            if (_launchAfter)
            {
                try
                {
                    string exe = Path.Combine(_installDir, BuildInfo.ExeName);
                    if (File.Exists(exe))
                    {
                        ProcessStartInfo psi = new ProcessStartInfo();
                        psi.FileName = exe;
                        psi.WorkingDirectory = _installDir;
                        psi.UseShellExecute = true;
                        Process.Start(psi);
                    }
                }
                catch (Exception ex)
                {
                    SetupLog.Error("启动主程序失败", ex);
                    DarkDialog.Error(this, "启动失败", "安装已完成，但自动启动失败：\n" + ex.Message);
                }
            }
            Close();
        }

        private void OpenInstallDir()
        {
            try
            {
                if (Directory.Exists(_installDir)) Process.Start("explorer.exe", FileOps.Quote(_installDir));
            }
            catch (Exception ex)
            {
                DarkDialog.Error(this, "无法打开目录", ex.Message);
            }
        }

        private void OpenLog()
        {
            try
            {
                if (!string.IsNullOrEmpty(_installLogPath) && File.Exists(_installLogPath))
                    Process.Start("notepad.exe", FileOps.Quote(_installLogPath));
                else
                    DarkDialog.Info(this, "安装日志", "日志文件尚未生成。");
            }
            catch (Exception ex)
            {
                DarkDialog.Error(this, "无法打开日志", ex.Message);
            }
        }

        private static bool IsPythonInstallDirectory(string dir)
        {
            if (string.IsNullOrEmpty(dir)) return false;
            try
            {
                return File.Exists(Path.Combine(dir, "src", "agent_cli.py")) &&
                    File.Exists(Path.Combine(dir, "tools", "python", "python.exe"));
            }
            catch
            {
                return false;
            }
        }

        private void AddLog(string line)
        {
            lock (_logGate)
            {
                _log.Add(line);
                if (_log.Count > 200) _log.RemoveAt(0);
            }
            _progressDirty = true;
        }

        private string[] SnapshotLog(int count)
        {
            lock (_logGate)
            {
                int take = Math.Min(count, _log.Count);
                string[] lines = new string[take];
                for (int i = 0; i < take; i++)
                    lines[i] = _log[_log.Count - take + i];
                return lines;
            }
        }

        private void Post(Action action)
        {
            if (IsDisposed) return;
            try
            {
                if (InvokeRequired) BeginInvoke(action);
                else action();
            }
            catch (ObjectDisposedException) { }
            catch (InvalidOperationException) { }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && _uiTimer != null)
            {
                _uiTimer.Stop();
                _uiTimer.Dispose();
                _uiTimer = null;
            }
            base.Dispose(disposing);
        }

        // ---------------- IInstallProgress ----------------

        bool IInstallProgress.Cancelled
        {
            get { return _cancelRequested; }
        }

        void IInstallProgress.Stage(int index, string text)
        {
            _stageIndex = index;
            _stageText = text;
            _progressDirty = true;
            SetupLog.Write("阶段：" + text);
        }

        void IInstallProgress.Percent(int percent, string detail)
        {
            _percent = percent;
            _detail = detail;
            _progressDirty = true;
        }

        void IInstallProgress.Log(string line)
        {
            AddLog(line);
        }

        bool IInstallProgress.ConfirmCloseApp(IList<string> running)
        {
            if (IsDisposed) return false;
            return (bool)Invoke(new Func<bool>(delegate
            {
                string names = string.Join("、", new List<string>(running).ToArray());
                return DarkDialog.Confirm(this, "需要关闭正在运行的程序",
                    "安装程序检测到以下进程正在使用安装目录：\n\n" + names +
                    "\n\n需要关闭它们才能继续安装。",
                    "关闭并继续", "取消安装", false);
            }));
        }
    }
}
