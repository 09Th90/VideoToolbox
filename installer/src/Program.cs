// @version 4.22.5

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
            // 随包 Python 运行时含超过 260 字符的深层目录：任何 IO 之前关掉 legacy 路径校验。
            AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
            AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            CommandLine cli = CommandLine.Parse(args);
            SetupLog.Init(cli.Get("LOG", string.Empty));
            SetupLog.Write("============================================================");
            SetupLog.Write("启动：" + Application.ExecutablePath);
            SetupLog.Write("参数：" + string.Join(" ", args));
            SetupLog.Write("系统：" + Environment.OSVersion + " / " + (Environment.Is64BitOperatingSystem ? "x64" : "x86"));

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
#if UNINSTALLER
                return RunUninstaller(cli);
#else
                return RunInstaller(cli);
#endif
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

#if !UNINSTALLER
        private static int RunInstaller(CommandLine cli)
        {
            if (_silent) return SilentInstall(cli);

            // 启动前先确认自带载荷完整，避免用户走到最后一步才失败。
            try
            {
                PayloadInfo info = Payload.Read(Application.ExecutablePath);
                SetupLog.Write("载荷校验通过：" + info.FileCount + " 个文件，" +
                    FileOps.FormatBytes(info.UncompressedBytes));
            }
            catch (Exception ex)
            {
                SetupLog.Error("安装包校验失败", ex);
                DarkDialog.Error(null, "安装包损坏", ex.Message + "\n\n请重新获取安装程序。");
                return 2;
            }

            string initialDir = cli.Get("DIR", string.Empty);
            using (InstallerWizard wizard = new InstallerWizard(initialDir))
            {
                Application.Run(wizard);
            }
            return 0;
        }

        private static int SilentInstall(CommandLine cli)
        {
            InstallOptions options = new InstallOptions();
            options.Silent = true;
            options.InstallDir = PathDefaults.ResolveSilentDir(cli);
            options.DesktopShortcut = !cli.Has("NODESKTOP");
            options.StartMenuShortcut = !cli.Has("NOSTARTMENU");
            options.Elevated = ProcessGuard.IsElevated;
            // 载荷已随包完整引擎时不再建目录联接；/PYTHONROOT 显式给出才覆盖（外置引擎）。
            string engine = cli.Get("PYTHONROOT", string.Empty);
            bool bundledEngine = false;
            try { bundledEngine = Payload.Read(Application.ExecutablePath).HasBundledEngine; }
            catch { }
            if (string.IsNullOrEmpty(engine) && !bundledEngine && !cli.Has("NOPYTHON"))
            {
                var candidates = EngineLink.Detect(AppDomain.CurrentDomain.BaseDirectory);
                if (candidates.Count > 0) engine = candidates[0].Path;
            }
            options.EngineRoot = engine;
            options.LinkEngine = !cli.Has("NOPYTHON") && !string.IsNullOrEmpty(engine) && EngineLink.IsEngineRoot(engine);

            SetupLog.Write("静默安装目录：" + options.InstallDir);
            SilentInstallProgress progress = new SilentInstallProgress();
            InstallResult result = InstallEngine.Run(options, progress);
            SetupLog.Write(result.Success ? "静默安装成功。" : "静默安装失败：" + result.Error);

            if (result.Success && cli.Has("LAUNCH"))
            {
                try
                {
                    string exe = Path.Combine(options.InstallDir, BuildInfo.ExeName);
                    if (File.Exists(exe)) Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true });
                }
                catch (Exception ex)
                {
                    SetupLog.Error("静默安装后启动失败", ex);
                }
            }

            if (result.Success) return 0;
            return result.Cancelled ? 2 : 1;
        }
#endif

#if UNINSTALLER
        private static int RunUninstaller(CommandLine cli)
        {
            if (_silent) return SilentUninstall(cli);

            using (UninstallWizard wizard = new UninstallWizard())
            {
                Application.Run(wizard);
            }
            return 0;
        }

        private static int SilentUninstall(CommandLine cli)
        {
            UninstallOptions options = new UninstallOptions();
            options.Silent = true;
            options.InstallDir = cli.Get("DIR", Path.GetDirectoryName(Application.ExecutablePath));
            options.KeepUserData = !cli.Has("DELETEDATA");
            options.ForceRemoveAll = cli.Has("FORCE");

            SetupLog.Write("静默卸载目录：" + options.InstallDir);
            SilentUninstallProgress progress = new SilentUninstallProgress(options.ForceRemoveAll);
            UninstallResult result = UninstallEngine.Run(options, progress);
            SetupLog.Write(result.Success ? "静默卸载成功。" : "静默卸载失败：" + result.Error);
            return result.Success ? 0 : (result.Cancelled ? 2 : 1);
        }
#endif

        private sealed class SilentInstallProgress : IInstallProgress
        {
            private int _lastLogged = -10;

            public bool Cancelled { get { return false; } }

            public void Stage(int index, string text)
            {
                SetupLog.Write("阶段 " + index + "：" + text);
            }

            public void Percent(int percent, string detail)
            {
                if (percent >= _lastLogged + 10 || percent >= 100)
                {
                    _lastLogged = percent;
                    SetupLog.Write("进度 " + percent + "%：" + detail);
                }
            }

            public void Log(string line)
            {
                SetupLog.Write(line);
            }

            public bool ConfirmCloseApp(System.Collections.Generic.IList<string> running)
            {
                SetupLog.Write("静默模式：自动关闭正在运行的程序。");
                return true;
            }
        }

        private sealed class SilentUninstallProgress : IUninstallProgress
        {
            private readonly bool _force;
            private int _lastLogged = -10;

            public SilentUninstallProgress(bool force)
            {
                _force = force;
            }

            public bool Cancelled { get { return false; } }

            public void Stage(int index, string text)
            {
                SetupLog.Write("阶段 " + index + "：" + text);
            }

            public void Percent(int percent, string detail)
            {
                if (percent >= _lastLogged + 10 || percent >= 100)
                {
                    _lastLogged = percent;
                    SetupLog.Write("进度 " + percent + "%：" + detail);
                }
            }

            public void Log(string line)
            {
                SetupLog.Write(line);
            }

            public bool ConfirmRemoveAll(string installDir)
            {
                return _force;
            }
        }
    }
}
