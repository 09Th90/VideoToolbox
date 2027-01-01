using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace VideoToolbox.Setup
{
    /// <summary>轻量化在线安装向导（复用项目 Theme 深色主题，零第三方控件库）。</summary>
    internal sealed class OnlineWizard : Form, IInstallProgress
    {
        private readonly Panel _sidebar;
        private readonly Label[] _stepLabels = new Label[4];
        private readonly Panel[] _pages = new Panel[4];
        private readonly Button _backBtn;
        private readonly Button _nextBtn;
        private readonly Button _cancelBtn;

        private TextBox _dirBox;
        private TextBox _refBox;
        private CheckBox _buildCheck;
        private CheckBox _desktopCheck;
        private CheckBox _startMenuCheck;
        private CheckBox _launchCheck;
        private ProgressBar _progressBar;
        private Label _stageLabel;
        private Label _detailLabel;
        private TextBox _logBox;
        private Label _finishTitle;
        private Label _finishBody;

        private int _stepIndex;
        private volatile bool _cancelled;
        private bool _installing;
        private bool _finished;
        private InstallResult _result;

        public bool Cancelled { get { return _cancelled; } }

        private readonly string _runtimeUrl;
        private readonly string _runtimeSha256;
        private readonly bool _skipRuntime;

        public OnlineWizard(string initialDir, string initialRef)
            : this(initialDir, initialRef, string.Empty, false, string.Empty)
        {
        }

        public OnlineWizard(string initialDir, string initialRef, string runtimeUrl, bool skipRuntime, string runtimeSha256)
        {
            _runtimeUrl = runtimeUrl ?? string.Empty;
            _skipRuntime = skipRuntime;
            _runtimeSha256 = runtimeSha256 ?? string.Empty;
            Text = BuildInfo.ProductName + " 在线安装 v" + BuildInfo.Version;
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = true;
            ClientSize = new Size(780, 460);
            BackColor = Theme.Bg;
            ForeColor = Theme.Text;
            Font = Theme.F(9.5f);

            // 左侧步骤条
            _sidebar = new Panel
            {
                Location = new Point(0, 0),
                Size = new Size(200, 460),
                BackColor = Theme.Sidebar
            };
            Label brand = new Label
            {
                Text = BuildInfo.ProductName,
                Location = new Point(22, 28),
                Size = new Size(160, 30),
                ForeColor = Theme.Accent,
                Font = Theme.F(13f, FontStyle.Bold)
            };
            Label ver = new Label
            {
                Text = "v" + BuildInfo.Version + " · 在线轻量化",
                Location = new Point(22, 58),
                Size = new Size(160, 22),
                ForeColor = Theme.Dim,
                Font = Theme.F(8.5f)
            };
            _sidebar.Controls.Add(brand);
            _sidebar.Controls.Add(ver);

            string[] steps = new string[] { "1. 欢迎使用", "2. 部署选项", "3. 拉取与部署", "4. 安装完成" };
            for (int i = 0; i < steps.Length; i++)
            {
                Label lbl = new Label
                {
                    Text = steps[i],
                    Location = new Point(22, 114 + i * 38),
                    Size = new Size(160, 28),
                    ForeColor = Theme.Dim,
                    Font = Theme.F(9.5f)
                };
                _stepLabels[i] = lbl;
                _sidebar.Controls.Add(lbl);
            }
            Controls.Add(_sidebar);

            // 右侧内容区
            Panel content = new Panel
            {
                Location = new Point(200, 0),
                Size = new Size(580, 396),
                BackColor = Theme.Bg
            };
            Controls.Add(content);

            BuildWelcomePage();
            BuildOptionsPage(
                string.IsNullOrEmpty(initialDir) ? PathDefaults.DefaultInstallDir() : FileOps.NormalizeDir(initialDir),
                string.IsNullOrEmpty(initialRef) ? BuildInfo.DefaultGitRef : initialRef
            );
            BuildProgressPage();
            BuildFinishPage();

            foreach (Panel page in _pages)
            {
                page.Location = new Point(22, 22);
                page.Size = new Size(536, 356);
                page.BackColor = Theme.Bg;
                page.Visible = false;
                content.Controls.Add(page);
            }

            // 底部按钮栏
            Panel footer = new Panel
            {
                Location = new Point(200, 396),
                Size = new Size(580, 64),
                BackColor = Theme.SidebarDeep
            };
            _backBtn = MakeButton("上一步", 272, 16, 90, 32, Theme.Card, Theme.Text);
            _nextBtn = MakeButton("下一步", 370, 16, 96, 32, Theme.Accent, Theme.AccentInk);
            _cancelBtn = MakeButton("取消", 474, 16, 84, 32, Theme.Card, Theme.Text);
            _backBtn.Click += delegate { if (!_installing && _stepIndex > 0 && !_finished) ShowPage(_stepIndex - 1); };
            _nextBtn.Click += OnNextClick;
            _cancelBtn.Click += OnCancelClick;
            footer.Controls.Add(_backBtn);
            footer.Controls.Add(_nextBtn);
            footer.Controls.Add(_cancelBtn);
            Controls.Add(footer);

            FormClosing += delegate(object s, FormClosingEventArgs e)
            {
                if (_installing)
                {
                    _cancelled = true;
                    e.Cancel = true;
                    Log("正在取消安装…");
                }
            };

            ShowPage(0);
        }

        private void BuildWelcomePage()
        {
            Panel p = new Panel();
            p.Controls.Add(MakeLabel("欢迎使用 " + BuildInfo.ProductName + " 在线安装器", 15f, FontStyle.Bold, Theme.Text, 0, 8, 530, 34));
            p.Controls.Add(MakeLabel(
                "版本 " + BuildInfo.Version + "  ·  全栈自研轻量化部署\n\n" +
                "本安装包不包含庞大运行时与本地模型，体积仅约数百 KB。\n" +
                "安装时直接从 GitHub 拉取程序源码并完成部署：\n\n" +
                "  • 源仓库：" + BuildInfo.DefaultRepoUrl + "\n" +
                "  • 默认版本：" + BuildInfo.DefaultGitRef + "\n" +
                "  • 仅部署程序本身，不附带 asr_model / live_model 等本地模型\n" +
                "  • 优先使用 Git 拉取，无 Git 时自动回退 HTTPS ZIP 归档下载\n" +
                "  • 若检测到 Node.js，将自动执行 npm install 与客户端构建",
                9.8f, FontStyle.Regular, Theme.Dim, 0, 56, 530, 260));
            _pages[0] = p;
        }

        private void BuildOptionsPage(string defaultDir, string defaultRef)
        {
            Panel p = new Panel();
            p.Controls.Add(MakeLabel("选择安装位置与部署选项", 13.5f, FontStyle.Bold, Theme.Text, 0, 4, 530, 28));

            p.Controls.Add(MakeLabel("安装目录：", 9.5f, FontStyle.Regular, Theme.Dim, 0, 46, 200, 22));
            _dirBox = new TextBox
            {
                Text = defaultDir,
                Location = new Point(0, 70),
                Size = new Size(436, 28),
                BackColor = Theme.InputBg,
                ForeColor = Theme.Text,
                BorderStyle = BorderStyle.FixedSingle,
                Font = Theme.F(9.5f)
            };
            Button browse = MakeButton("浏览…", 446, 68, 86, 30, Theme.Card, Theme.Text);
            browse.Click += delegate
            {
                using (FolderBrowserDialog dlg = new FolderBrowserDialog())
                {
                    dlg.SelectedPath = _dirBox.Text;
                    dlg.Description = "选择视频工具箱安装目录";
                    if (dlg.ShowDialog(this) == DialogResult.OK) _dirBox.Text = dlg.SelectedPath;
                }
            };

            p.Controls.Add(MakeLabel("GitHub 标签 / 分支（默认 " + BuildInfo.DefaultGitRef + "）：", 9.5f, FontStyle.Regular, Theme.Dim, 0, 114, 420, 22));
            _refBox = new TextBox
            {
                Text = defaultRef,
                Location = new Point(0, 138),
                Size = new Size(240, 28),
                BackColor = Theme.InputBg,
                ForeColor = Theme.Text,
                BorderStyle = BorderStyle.FixedSingle,
                Font = Theme.F(9.5f)
            };

            _buildCheck = MakeCheck("检测到 Node.js 时自动安装依赖并构建程序", true, 0, 186, 480);
            _desktopCheck = MakeCheck("创建桌面快捷方式", true, 0, 220, 320);
            _startMenuCheck = MakeCheck("创建开始菜单快捷方式与卸载入口", true, 0, 254, 380);

            p.Controls.Add(_dirBox);
            p.Controls.Add(browse);
            p.Controls.Add(_refBox);
            p.Controls.Add(_buildCheck);
            p.Controls.Add(_desktopCheck);
            p.Controls.Add(_startMenuCheck);
            _pages[1] = p;
        }

        private void BuildProgressPage()
        {
            Panel p = new Panel();
            _stageLabel = MakeLabel("准备部署…", 13f, FontStyle.Bold, Theme.Text, 0, 4, 530, 28);
            _detailLabel = MakeLabel("等待开始", 9.2f, FontStyle.Regular, Theme.Dim, 0, 36, 530, 22);
            _progressBar = new ProgressBar
            {
                Location = new Point(0, 64),
                Size = new Size(532, 18),
                Minimum = 0,
                Maximum = 100,
                Value = 0
            };
            _logBox = new TextBox
            {
                Location = new Point(0, 94),
                Size = new Size(532, 248),
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                BackColor = Theme.LogBg,
                ForeColor = Theme.Dim,
                BorderStyle = BorderStyle.FixedSingle,
                Font = new Font("Consolas", 8.5f)
            };
            p.Controls.Add(_stageLabel);
            p.Controls.Add(_detailLabel);
            p.Controls.Add(_progressBar);
            p.Controls.Add(_logBox);
            _pages[2] = p;
        }

        private void BuildFinishPage()
        {
            Panel p = new Panel();
            _finishTitle = MakeLabel("部署完成", 15f, FontStyle.Bold, Theme.Accent, 0, 8, 530, 32);
            _finishBody = MakeLabel("", 9.6f, FontStyle.Regular, Theme.Dim, 0, 52, 530, 210);
            _launchCheck = MakeCheck("关闭向导后立即启动视频工具箱", true, 0, 276, 360);
            p.Controls.Add(_finishTitle);
            p.Controls.Add(_finishBody);
            p.Controls.Add(_launchCheck);
            _pages[3] = p;
        }

        private static Label MakeLabel(string text, float size, FontStyle style, Color color, int x, int y, int w, int h)
        {
            return new Label
            {
                Text = text,
                Location = new Point(x, y),
                Size = new Size(w, h),
                ForeColor = color,
                BackColor = Color.Transparent,
                Font = Theme.F(size, style)
            };
        }

        private static CheckBox MakeCheck(string text, bool isChecked, int x, int y, int w)
        {
            return new CheckBox
            {
                Text = text,
                Checked = isChecked,
                Location = new Point(x, y),
                Size = new Size(w, 26),
                ForeColor = Theme.Text,
                BackColor = Color.Transparent,
                Font = Theme.F(9.5f)
            };
        }

        private static Button MakeButton(string text, int x, int y, int w, int h, Color bg, Color fg)
        {
            Button btn = new Button
            {
                Text = text,
                Location = new Point(x, y),
                Size = new Size(w, h),
                FlatStyle = FlatStyle.Flat,
                BackColor = bg,
                ForeColor = fg,
                Font = Theme.F(9.2f, bg == Theme.Accent ? FontStyle.Bold : FontStyle.Regular)
            };
            btn.FlatAppearance.BorderColor = bg == Theme.Accent ? Theme.Accent : Theme.Border;
            return btn;
        }

        private void ShowPage(int index)
        {
            _stepIndex = index;
            for (int i = 0; i < _pages.Length; i++) _pages[i].Visible = (i == index);
            for (int i = 0; i < _stepLabels.Length; i++)
            {
                _stepLabels[i].ForeColor = i == index ? Theme.Accent : (i < index ? Theme.Text : Theme.Dim);
                _stepLabels[i].Font = Theme.F(9.5f, i == index ? FontStyle.Bold : FontStyle.Regular);
            }
            _backBtn.Visible = (index == 1);
            if (index == 0) { _nextBtn.Text = "下一步"; _nextBtn.Enabled = true; _cancelBtn.Visible = true; _cancelBtn.Enabled = true; }
            else if (index == 1) { _nextBtn.Text = "开始安装"; _nextBtn.Enabled = true; _cancelBtn.Visible = true; _cancelBtn.Enabled = true; }
            else if (index == 2) { _nextBtn.Text = "安装中…"; _nextBtn.Enabled = false; _cancelBtn.Visible = true; _cancelBtn.Enabled = true; }
            else { _nextBtn.Text = "完成"; _nextBtn.Enabled = true; _cancelBtn.Visible = false; }
        }

        private void OnNextClick(object sender, EventArgs e)
        {
            if (_stepIndex == 0) { ShowPage(1); return; }
            if (_stepIndex == 1)
            {
                InstallOptions opts = new InstallOptions
                {
                    InstallDir = _dirBox.Text.Trim(),
                    RepoUrl = BuildInfo.DefaultRepoUrl,
                    GitRef = _refBox.Text.Trim().Length > 0 ? _refBox.Text.Trim() : BuildInfo.DefaultGitRef,
                    RunBuild = _buildCheck.Checked,
                    RuntimeUrl = _runtimeUrl,
                    RuntimeSha256 = _runtimeSha256,
                    SkipRuntime = _skipRuntime,
                    DesktopShortcut = _desktopCheck.Checked,
                    StartMenuShortcut = _startMenuCheck.Checked,
                    Silent = false,
                    Elevated = ProcessGuard.IsElevated
                };
                if (string.IsNullOrEmpty(opts.InstallDir))
                {
                    MessageBox.Show(this, "请选择有效的安装目录。", "目录无效", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                StartInstall(opts);
                return;
            }
            if (_stepIndex == 3)
            {
                if (_result != null && _result.Success && _launchCheck.Checked)
                {
                    try
                    {
                        string launcher = Path.Combine(_result.Receipt.InstallDir, "启动视频工具箱.cmd");
                        if (File.Exists(launcher))
                            Process.Start(new ProcessStartInfo(launcher) { UseShellExecute = true, WorkingDirectory = _result.Receipt.InstallDir });
                    }
                    catch (Exception ex) { SetupLog.Error("启动程序失败", ex); }
                }
                Close();
            }
        }

        private void OnCancelClick(object sender, EventArgs e)
        {
            if (_installing)
            {
                _cancelled = true;
                _cancelBtn.Enabled = false;
                Log("正在取消安装…");
                return;
            }
            Close();
        }

        private void StartInstall(InstallOptions options)
        {
            _installing = true;
            _cancelled = false;
            ShowPage(2);
            ThreadPool.QueueUserWorkItem(delegate
            {
                InstallResult res = OnlineInstallEngine.Run(options, this);
                SafeInvoke(delegate
                {
                    _installing = false;
                    _finished = true;
                    _result = res;
                    ShowResult(res);
                });
            });
        }

        private void ShowResult(InstallResult res)
        {
            if (res.Success)
            {
                _finishTitle.ForeColor = Theme.Accent;
                _finishTitle.Text = "部署完成";
                string text = "已成功从 GitHub 拉取并部署 " + BuildInfo.ProductName + " v" + BuildInfo.Version + "。\n\n" +
                    "安装目录：" + res.Receipt.InstallDir + "\n" +
                    "拉取方式：" + res.SourceMethod + "（仅程序本身，无本地模型）\n" +
                    "文件数量：" + res.FileCount + " 个（" + FileOps.FormatBytes(res.DeployedBytes) + "）";
                if (!string.IsNullOrEmpty(res.Warning))
                    text += "\n\n注意：" + res.Warning;
                _finishBody.Text = text;
                _launchCheck.Visible = true;
            }
            else
            {
                _finishTitle.ForeColor = Theme.Danger;
                _finishTitle.Text = res.Cancelled ? "安装已取消" : "安装失败";
                _finishBody.Text = res.Error + "\n\n日志文件：" + SetupLog.Path;
                _launchCheck.Visible = false;
            }
            ShowPage(3);
        }

        public void Stage(int index, string text)
        {
            SafeInvoke(delegate { _stageLabel.Text = text; });
        }

        public void Percent(int percent, string detail)
        {
            SafeInvoke(delegate
            {
                int clamped = Math.Max(0, Math.Min(100, percent));
                _progressBar.Value = clamped;
                _detailLabel.Text = detail;
            });
        }

        public void Log(string line)
        {
            SafeInvoke(delegate
            {
                if (_logBox.TextLength > 32000) _logBox.Text = _logBox.Text.Substring(_logBox.TextLength - 16000);
                _logBox.AppendText(line + Environment.NewLine);
            });
        }

        public bool ConfirmCloseApp(IList<string> running)
        {
            bool yes = false;
            ManualResetEvent done = new ManualResetEvent(false);
            SafeInvoke(delegate
            {
                DialogResult dr = MessageBox.Show(this,
                    "检测到安装目录内有正在运行的视频工具箱进程，是否先关闭后继续？\n\n" + string.Join("\n", running),
                    "关闭运行中的程序", MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                yes = (dr == DialogResult.Yes);
                done.Set();
            });
            done.WaitOne();
            return yes;
        }

        private void SafeInvoke(MethodInvoker action)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try
            {
                if (InvokeRequired) BeginInvoke(action);
                else action();
            }
            catch { }
        }
    }
}
