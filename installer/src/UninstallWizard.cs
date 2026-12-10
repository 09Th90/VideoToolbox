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
    /// <summary>卸载向导：确认 → 卸载 → 完成。</summary>
    internal sealed class UninstallWizard : WizardForm, IUninstallProgress
    {
        private const int PageConfirm = 0;
        private const int PageProgress = 1;
        private const int PageFinish = 2;

        private readonly string _installDir;
        private readonly InstallReceipt _receipt;
        private readonly string _installedVersion;
        private readonly UninstallOptions _options = new UninstallOptions();

        private bool _keepUserData = true;
        private bool _busy;
        private bool _finished;
        private bool _dataDeleted;
        private string _stageText = "准备卸载";
        private string _detail = string.Empty;
        private int _stageIndex;
        private int _percent;
        private volatile bool _progressDirty;
        private string _error = string.Empty;
        private DateTime _startedAt;
        private Thread _worker;
        private System.Windows.Forms.Timer _uiTimer;
        private readonly List<string> _log = new List<string>();
        private readonly object _logGate = new object();

        public UninstallWizard()
        {
            string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
            InstallReceipt receipt = InstallReceipt.Load(exeDir);
            if (receipt == null)
            {
                InstalledInfo info = RegistryOps.ReadInstalled();
                if (info.Exists && Directory.Exists(info.InstallLocation))
                {
                    string location = FileOps.NormalizeDir(info.InstallLocation);
                    InstallReceipt atLocation = InstallReceipt.Load(location);
                    if (atLocation != null)
                    {
                        receipt = atLocation;
                        exeDir = location;
                    }
                }
            }
            _receipt = receipt;
            _installDir = receipt != null ? FileOps.NormalizeDir(receipt.InstallDir) : FileOps.NormalizeDir(exeDir);
            _installedVersion = receipt != null ? receipt.Version : BuildInfo.Version;

            _options.InstallDir = _installDir;
            _options.KeepUserData = true;

            _uiTimer = new System.Windows.Forms.Timer();
            _uiTimer.Interval = 120;
            _uiTimer.Tick += delegate
            {
                if (_busy || _progressDirty)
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
                if (PageIndex == PageProgress) return "正在卸载";
                if (PageIndex == PageFinish) return "卸载完成";
                return "卸载视频工具箱";
            }
        }

        protected override string PageSubtitle
        {
            get
            {
                if (PageIndex == PageProgress) return "正在删除程序文件，请勿关闭窗口。";
                if (PageIndex == PageFinish) return "程序已从本机移除。";
                return "确认卸载范围。用户数据可保留，便于以后重新安装。";
            }
        }

        protected override string[] Steps
        {
            get { return new string[] { "确认卸载", "删除文件", "完成" }; }
        }

        protected override int StepForPage
        {
            get { return PageIndex; }
        }

        protected override string PrimaryText
        {
            get
            {
                if (PageIndex == PageConfirm) return "卸载";
                if (PageIndex == PageProgress) return _busy ? "正在卸载…" : "重试";
                return "完成";
            }
        }

        protected override ButtonVisual PrimaryStyle
        {
            get { return PageIndex == PageConfirm ? ButtonVisual.Danger : ButtonVisual.Primary; }
        }

        protected override bool PrimaryEnabled
        {
            get
            {
                if (PageIndex == PageProgress) return !_busy && _error.Length > 0;
                return true;
            }
        }

        protected override bool ShowBack
        {
            get { return false; }
        }

        protected override bool ShowCancel
        {
            get { return PageIndex == PageConfirm; }
        }

        protected override bool Busy
        {
            get { return _busy; }
        }

        protected override bool CanClose()
        {
            if (_busy) return false;
            if (PageIndex == PageFinish) return true;
            if (!string.IsNullOrEmpty(_error))
                return DarkDialog.Confirm(this, "退出卸载", "卸载尚未完成，确定要退出吗？", "退出", "返回", false);
            return DarkDialog.Confirm(this, "退出卸载", "确定要退出卸载吗？", "退出", "继续卸载", false);
        }

        protected override void UpdateInputs()
        {
            SetInputVisible(PrimaryBox, false);
            SetInputVisible(SecondaryBox, false);
        }

        protected override void PaintPage(Graphics g, Rectangle body)
        {
            if (PageIndex == PageConfirm) PaintConfirm(g, body);
            else if (PageIndex == PageProgress) PaintProgress(g, body);
            else PaintFinish(g, body);
        }

        private void PaintConfirm(Graphics g, Rectangle body)
        {
            string exePath = Path.Combine(_installDir, BuildInfo.ExeName);
            bool drewIcon = false;
            try
            {
                if (File.Exists(exePath))
                {
                    using (Icon icon = Icon.ExtractAssociatedIcon(exePath))
                    {
                        if (icon != null)
                        {
                            g.DrawIcon(icon, new Rectangle(body.X, body.Y, Px(52), Px(52)));
                            drewIcon = true;
                        }
                    }
                }
            }
            catch { }
            if (!drewIcon) Theme.DrawLogo(g, new Rectangle(body.X, body.Y, Px(52), Px(52)));

            Txt(g, BuildInfo.ProductName, Theme.F(20f, FontStyle.Bold), Theme.Text,
                new Rectangle(body.X + Px(68), body.Y + Px(1), body.Width - Px(68), Px(30)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, "版本 " + _installedVersion + "  ·  " + BuildInfo.Edition, Theme.F(9f), Theme.Dim,
                new Rectangle(body.X + Px(68), body.Y + Px(30), body.Width - Px(68), Px(20)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            DrawInfoRow(g, body.Y + Px(76), "安装位置", _installDir);
            DrawInfoRow(g, body.Y + Px(102), "占用空间", FileOps.FormatBytes(FileOps.GetDirectorySize(_installDir)));

            using (Pen line = new Pen(Theme.Border, 1f))
                g.DrawLine(line, body.X, body.Y + Px(136), body.Right, body.Y + Px(136));

            Rectangle keepRow = new Rectangle(body.X, body.Y + Px(150), body.Width, Px(30));
            DrawCheck(g, "keepData", keepRow, _keepUserData, "保留用户数据（推荐）", null, true);
            AddHit("keepData", keepRow, delegate { _keepUserData = !_keepUserData; Invalidate(); }, true);
            Txt(g, "配置、日志与本地数据：" + UserDataDisplay(), Theme.F(8.5f), Theme.Faint,
                new Rectangle(body.X + Px(32), body.Y + Px(180), body.Width - Px(32), Px(20)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);

            Rectangle warn = new Rectangle(body.X, body.Y + Px(212), body.Width, Px(64));
            DrawCard(g, warn, Theme.DangerSoft, Color.FromArgb(96, 52, 54));
            Txt(g, _keepUserData ? "将删除程序文件、快捷方式与注册表项" : "将删除程序文件、快捷方式、注册表项与用户数据",
                Theme.F(9f, FontStyle.Bold), Theme.Danger,
                new Rectangle(warn.X + Px(14), warn.Y + Px(9), warn.Width - Px(28), Px(20)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, _keepUserData ? "用户数据会保留，之后重新安装可继续使用。" : "此操作不可恢复，请确认已不再需要这些数据。",
                Theme.F(8.5f), Theme.Dim,
                new Rectangle(warn.X + Px(14), warn.Y + Px(31), warn.Width - Px(28), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            Rectangle openLink = new Rectangle(body.X, body.Bottom - Px(28), Px(120), Px(24));
            DrawLink(g, "openDir", openLink, "打开安装目录", delegate
            {
                try
                {
                    if (Directory.Exists(_installDir)) Process.Start("explorer.exe", FileOps.Quote(_installDir));
                }
                catch { }
            });
        }

        private void PaintProgress(Graphics g, Rectangle body)
        {
            if (_error.Length > 0 && !_busy)
            {
                Rectangle card = new Rectangle(body.X, body.Y, body.Width, Px(150));
                DrawCard(g, card, Theme.DangerSoft, Color.FromArgb(96, 52, 54));
                Txt(g, "卸载未完成", Theme.F(14f, FontStyle.Bold), Theme.Danger,
                    new Rectangle(card.X + Px(18), card.Y + Px(14), card.Width - Px(36), Px(28)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
                Txt(g, _error, Theme.F(9f), Theme.Dim,
                    new Rectangle(card.X + Px(18), card.Y + Px(48), card.Width - Px(36), Px(72)),
                    TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);
                Rectangle logLink = new Rectangle(body.X, card.Bottom + Px(12), Px(140), Px(24));
                DrawLink(g, "openLog", logLink, "打开卸载日志", delegate
                {
                    try
                    {
                        if (!string.IsNullOrEmpty(SetupLog.Path) && File.Exists(SetupLog.Path))
                            Process.Start("notepad.exe", FileOps.Quote(SetupLog.Path));
                    }
                    catch { }
                });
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

            DrawProgress(g, new Rectangle(body.X, body.Y + Px(58), body.Width, Px(9)), _percent);

            string[] labels = new string[] { "关闭正在运行的程序", "删除快捷方式与程序文件", "清理注册表与引擎联接", "删除用户数据（可选）" };
            int stepTop = body.Y + Px(96);
            for (int i = 0; i < labels.Length; i++)
            {
                int y = stepTop + i * Px(30);
                bool done = i < _stageIndex;
                bool active = i == _stageIndex && _busy;
                Rectangle dot = new Rectangle(body.X + Px(2), y + Px(7), Px(14), Px(14));
                if (done)
                {
                    Theme.FillRound(g, dot, Px(7), Theme.Accent);
                    using (Pen pen = new Pen(Theme.AccentInk, Math.Max(1.2f, S * 1.3f)))
                    {
                        pen.StartCap = LineCap.Round;
                        pen.EndCap = LineCap.Round;
                        g.DrawLine(pen, dot.X + Px(3), dot.Y + Px(7), dot.X + Px(6), dot.Y + Px(10));
                        g.DrawLine(pen, dot.X + Px(6), dot.Y + Px(10), dot.X + Px(11), dot.Y + Px(4));
                    }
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
                Txt(g, labels[i], Theme.F(9f, active ? FontStyle.Bold : FontStyle.Regular),
                    done || active ? Theme.Text : Theme.Faint,
                    new Rectangle(dot.Right + Px(12), y, body.Width - Px(60), Px(28)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            }

            Rectangle logBox = new Rectangle(body.X, body.Bottom - Px(72), body.Width, Px(72));
            DrawCard(g, logBox, Theme.LogBg, Theme.Border);
            string[] lines = SnapshotLog(4);
            for (int i = 0; i < lines.Length; i++)
            {
                Txt(g, lines[i], Theme.F(7.5f), i == lines.Length - 1 ? Theme.Dim : Theme.Faint,
                    new Rectangle(logBox.X + Px(12), logBox.Y + Px(7) + i * Px(15), logBox.Width - Px(24), Px(15)),
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
            }
        }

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
            Txt(g, "卸载完成", Theme.F(20f, FontStyle.Bold), Theme.Text,
                new Rectangle(circle.Right + Px(20), body.Y + Px(6), body.Width - Px(76), Px(34)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, "视频工具箱已从本机移除。", Theme.F(9f), Theme.Dim,
                new Rectangle(circle.Right + Px(20), body.Y + Px(36), body.Width - Px(76), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);

            int top = body.Y + Px(94);
            DrawRow(g, top, "程序目录", _installDir + "（空目录会自动删除）");
            if (_dataDeleted)
                DrawRow(g, top + Px(30), "用户数据", "已按选择删除");
            else
                DrawRow(g, top + Px(30), "用户数据", UserDataDisplay() + "（已保留）");
            DrawRow(g, top + Px(60), "注册表", "卸载信息与快捷方式已清理");

            Rectangle note = new Rectangle(body.X, top + Px(104), body.Width, Px(62));
            DrawCard(g, note, Color.FromArgb(29, 33, 38), Theme.Border);
            Txt(g, _dataDeleted ? "如需彻底清理，可手动删除残留的引擎目录。" : "重新安装视频工具箱后，原有配置与数据会继续生效。",
                Theme.F(8.5f), Theme.Dim,
                new Rectangle(note.X + Px(14), note.Y + Px(10), note.Width - Px(28), Px(40)),
                TextFormatFlags.Left | TextFormatFlags.Top | TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix);
        }

        private void DrawRow(Graphics g, int y, string label, string value)
        {
            Rectangle body = BodyRect;
            Txt(g, label, Theme.F(8.5f), Theme.Faint,
                new Rectangle(body.X, y, Px(70), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, value, Theme.F(9f), Theme.Text,
                new Rectangle(body.X + Px(74), y, body.Width - Px(74), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
        }

        private void DrawInfoRow(Graphics g, int y, string label, string value)
        {
            Rectangle body = BodyRect;
            Txt(g, label, Theme.F(8.5f), Theme.Faint,
                new Rectangle(body.X, y, Px(70), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
            Txt(g, value, Theme.F(9f), Theme.Text,
                new Rectangle(body.X + Px(74), y, body.Width - Px(74), Px(22)),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
        }

        private string UserDataDisplay()
        {
            string roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            return Path.Combine(roaming, "视频工具箱");
        }

        protected override void OnPrimary()
        {
            if (PageIndex == PageConfirm)
            {
                if (!Directory.Exists(_installDir))
                {
                    DarkDialog.Error(this, "无法卸载", "安装目录不存在，程序可能已经被删除。");
                    return;
                }
                _options.KeepUserData = _keepUserData;
                StartUninstall();
                return;
            }
            if (PageIndex == PageProgress)
            {
                if (!_busy && _error.Length > 0)
                {
                    _error = string.Empty;
                    StartUninstall();
                }
                return;
            }
            Close();
        }

        private void StartUninstall()
        {
            _busy = true;
            _error = string.Empty;
            _percent = 0;
            _stageIndex = 0;
            _stageText = "准备卸载";
            _detail = "正在关闭相关进程";
            _startedAt = DateTime.Now;
            lock (_logGate) _log.Clear();
            GoToPage(PageProgress);
            Invalidate();

            _worker = new Thread(delegate()
            {
                UninstallResult result = UninstallEngine.Run(_options, this);
                Post(delegate { OnUninstallDone(result); });
            });
            _worker.IsBackground = true;
            _worker.Name = "VideoToolboxUninstaller";
            _worker.Start();
        }

        private void OnUninstallDone(UninstallResult result)
        {
            _busy = false;
            _percent = result.Success ? 100 : _percent;
            _dataDeleted = result.DataDeleted;
            if (result.Success)
            {
                _finished = true;
                _stageIndex = 4;
                _stageText = "卸载完成";
                _detail = "程序已移除";
                _progressDirty = true;
                GoToPage(PageFinish);
            }
            else
            {
                _error = string.IsNullOrEmpty(result.Error) ? "未知错误，请查看卸载日志。" : result.Error;
                _stageText = "卸载未完成";
                _detail = "请查看日志后重试";
                _progressDirty = true;
                Invalidate();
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
                for (int i = 0; i < take; i++) lines[i] = _log[_log.Count - take + i];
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

        // ---------------- IUninstallProgress ----------------

        bool IUninstallProgress.Cancelled
        {
            get { return false; }
        }

        void IUninstallProgress.Stage(int index, string text)
        {
            _stageIndex = index;
            _stageText = text;
            _progressDirty = true;
            SetupLog.Write("阶段：" + text);
        }

        void IUninstallProgress.Percent(int percent, string detail)
        {
            _percent = percent;
            _detail = detail;
            _progressDirty = true;
        }

        void IUninstallProgress.Log(string line)
        {
            AddLog(line);
        }

        bool IUninstallProgress.ConfirmRemoveAll(string installDir)
        {
            if (IsDisposed) return false;
            return (bool)Invoke(new Func<bool>(delegate
            {
                return DarkDialog.Confirm(this, "缺少安装记录",
                    "安装目录中没有找到 installer-receipt.txt，无法精确卸载。\n\n" +
                    "是否删除整个安装目录？\n" + installDir + "\n\n目录中的其他文件也会被删除。",
                    "删除整个目录", "取消", true);
            }));
        }
    }
}
