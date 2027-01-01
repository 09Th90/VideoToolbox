using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace VideoToolbox.Setup
{
    internal static class Program
    {
        private static bool _silent;

        [STAThread]
        private static int Main(string[] args)
        {
            AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
            AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            CommandLine cli = CommandLine.Parse(args);
            SetupLog.Init(cli.Get("LOG", string.Empty));
            SetupLog.Write("============================================================");
            SetupLog.Write("在线安装器启动：" + Application.ExecutablePath);
            SetupLog.Write("参数：" + string.Join(" ", args));
            SetupLog.Write("版本：" + BuildInfo.Version + " / 默认仓库：" + BuildInfo.DefaultRepoUrl + " @ " + BuildInfo.DefaultGitRef);

            _silent = cli.Has("S") || cli.Has("SILENT") || cli.Has("VERYSILENT");
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs e)
            {
                SetupLog.Error("界面线程未处理异常", e.Exception);
                if (!_silent)
                    DarkDialog.Error(null, "安装程序出错", e.Exception.Message + "\n\n日志：" + SetupLog.Path);
            };
            AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs e)
            {
                SetupLog.Error("未处理异常", e.ExceptionObject as Exception);
            };

            try
            {
                if (_silent) return SilentInstall(cli);

                string initialDir = cli.Get("DIR", string.Empty);
                string initialRef = cli.Get("REF", cli.Get("BRANCH", string.Empty));
                using (OnlineWizard wizard = new OnlineWizard(initialDir, initialRef, cli.Get("RUNTIME_URL", string.Empty), cli.Has("SKIPRUNTIME"), cli.Get("RUNTIME_SHA256", string.Empty)))
                {
                    Application.Run(wizard);
                }
                return 0;
            }
            catch (Exception ex)
            {
                SetupLog.Error("程序退出异常", ex);
                if (!_silent)
                    DarkDialog.Error(null, "安装程序出错", ex.Message + "\n\n日志：" + SetupLog.Path);
                return 1;
            }
            finally
            {
                SetupLog.Write("程序退出。");
                SetupLog.Close();
            }
        }

        private static int SilentInstall(CommandLine cli)
        {
            InstallOptions options = new InstallOptions();
            options.Silent = true;
            options.InstallDir = PathDefaults.ResolveSilentDir(cli);
            options.RepoUrl = cli.Get("REPO", BuildInfo.DefaultRepoUrl);
            options.GitRef = cli.Get("REF", cli.Get("BRANCH", BuildInfo.DefaultGitRef));
            options.RunBuild = !cli.Has("SKIPBUILD");
            options.RuntimeUrl = cli.Get("RUNTIME_URL", string.Empty);
            options.RuntimeSha256 = cli.Get("RUNTIME_SHA256", string.Empty);
            options.SkipRuntime = cli.Has("SKIPRUNTIME");
            options.DesktopShortcut = !cli.Has("NODESKTOP");
            options.StartMenuShortcut = !cli.Has("NOSTARTMENU");
            options.Elevated = ProcessGuard.IsElevated;

            SetupLog.Write("静默在线安装目录：" + options.InstallDir);
            SilentInstallProgress progress = new SilentInstallProgress();
            InstallResult result = OnlineInstallEngine.Run(options, progress);
            SetupLog.Write(result.Success ? "静默在线安装成功。" : "静默在线安装失败：" + result.Error);
            if (!string.IsNullOrEmpty(result.Warning)) SetupLog.Write("提示：" + result.Warning);

            if (result.Success && cli.Has("LAUNCH"))
            {
                try
                {
                    string launcher = Path.Combine(options.InstallDir, "启动视频工具箱.cmd");
                    if (File.Exists(launcher))
                        Process.Start(new ProcessStartInfo(launcher) { UseShellExecute = true, WorkingDirectory = options.InstallDir });
                }
                catch (Exception ex)
                {
                    SetupLog.Error("静默安装后启动失败", ex);
                }
            }

            if (result.Success) return 0;
            return result.Cancelled ? 2 : 1;
        }

        private sealed class SilentInstallProgress : IInstallProgress
        {
            private int _lastLogged = -10;
            public bool Cancelled { get { return false; } }
            public void Stage(int index, string text) { SetupLog.Write("阶段 " + index + "：" + text); }
            public void Percent(int percent, string detail)
            {
                if (percent >= _lastLogged + 10 || percent >= 100)
                {
                    _lastLogged = percent;
                    SetupLog.Write("进度 " + percent + "%：" + detail);
                }
            }
            public void Log(string line) { SetupLog.Write(line); }
            public bool ConfirmCloseApp(System.Collections.Generic.IList<string> running)
            {
                SetupLog.Write("静默模式：自动关闭正在运行的程序。");
                return true;
            }
        }
    }
}
