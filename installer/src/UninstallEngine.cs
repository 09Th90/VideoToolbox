
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

namespace VideoToolbox.Setup
{
    internal sealed class UninstallOptions
    {
        public string InstallDir = string.Empty;
        public bool KeepUserData = true;
        public bool ForceRemoveAll;
        public bool Silent;
    }

    internal sealed class UninstallResult
    {
        public bool Success;
        public bool Cancelled;
        public string Error = string.Empty;
        public bool DataDeleted;
        public string InstallDir = string.Empty;
    }

    internal interface IUninstallProgress
    {
        bool Cancelled { get; }
        void Stage(int index, string text);
        void Percent(int percent, string detail);
        void Log(string line);
        bool ConfirmRemoveAll(string installDir);
    }

    internal static class UninstallEngine
    {
        public static readonly string[] UserDataDirectories = new string[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "视频工具箱"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "video-toolbox")
        };

        public static UninstallResult Run(UninstallOptions options, IUninstallProgress progress)
        {
            UninstallResult result = new UninstallResult();
            string installDir = FileOps.NormalizeDir(options.InstallDir);
            result.InstallDir = installDir;

            try
            {
                SetupLog.Write("========== 开始卸载 ==========");
                SetupLog.Write("安装目录：" + installDir);

                if (installDir.Length == 0 || !Directory.Exists(installDir))
                    throw new InvalidOperationException("安装目录不存在，可能已经被删除。");

                progress.Stage(0, "准备卸载");
                progress.Percent(2, "关闭正在运行的程序");
                ProcessGuard.CloseRunning(installDir, progress.Log);

                InstallReceipt receipt = InstallReceipt.Load(installDir);
                if (receipt == null)
                {
                    if (!options.ForceRemoveAll && !progress.ConfirmRemoveAll(installDir))
                        return Cancelled(result, "缺少安装记录，已取消卸载。");

                    progress.Log("未找到安装回执，按用户确认删除整个安装目录。");
                    DeleteDirectoryBestEffort(installDir);
                    RegistryOps.RemoveUninstallEntry();
                    if (!options.KeepUserData) DeleteUserData(progress, installDir);
                    ScheduleSelfDelete(installDir);
                    progress.Percent(100, "卸载完成（强制清理）");
                    result.Success = true;
                    return result;
                }

                progress.Stage(1, "清理快捷方式");
                foreach (string shortcut in receipt.Shortcuts)
                    Shortcuts.Delete(shortcut);
                string startFolder = Shortcuts.StartMenuFolder;
                try
                {
                    if (Directory.Exists(startFolder) && Directory.GetFileSystemEntries(startFolder).Length == 0)
                        Directory.Delete(startFolder, false);
                }
                catch { }
                progress.Percent(10, "快捷方式已清理");

                progress.Stage(2, "移除引擎关联");
                if (receipt.EngineLinked)
                    EngineLink.Unlink(installDir);
                progress.Percent(14, "引擎关联已处理");

                progress.Stage(3, "删除程序文件");
                int total = Math.Max(1, receipt.Files.Count);
                int done = 0;
                foreach (string relative in receipt.Files)
                {
                    if (progress.Cancelled) return Cancelled(result, "卸载已取消。");
                    string path = SafeCombine(installDir, relative);
                    if (path == null) continue;
                    if (FileOps.PathEquals(path, Application.ExecutablePath)) continue;
                    FileOps.DeleteFileQuiet(path);
                    done++;
                    if (done % 8 == 0 || done == total)
                        progress.Percent(14 + done * 56 / total, relative);
                }

                // 校准内核运行时（.runtime，独立 Python + hermes-venv）文件多，不逐条列入回执；安装成功时按目录整体清理
                if (string.Equals(receipt.RuntimeState, "installed", StringComparison.OrdinalIgnoreCase))
                {
                    string runtimeDir = Path.Combine(installDir, ".runtime");
                    if (Directory.Exists(FileOps.LongPath(runtimeDir)))
                    {
                        try
                        {
                            progress.Log("删除校准内核运行时：" + runtimeDir);
                            Directory.Delete(FileOps.LongPath(runtimeDir), true);
                        }
                        catch (Exception ex)
                        {
                            SetupLog.Error("删除校准内核运行时目录失败", ex);
                        }
                    }
                }

                // 回执与空目录收尾
                string receiptPath = receipt.ReceiptPath;
                FileOps.DeleteFileQuiet(receiptPath);
                // Electron/Chromium 运行期可能在安装根目录留下诊断日志，不属于用户数据。
                FileOps.DeleteFileQuiet(Path.Combine(installDir, "debug.log"));
                FileOps.DeleteFileQuiet(Path.Combine(installDir, "chrome_debug.log"));
                FileOps.DeleteEmptyDirectories(installDir);
                progress.Percent(74, "程序文件已删除");

                progress.Stage(4, "移除安装注册信息");
                RegistryOps.RemoveUninstallEntry();
                progress.Percent(84, "注册信息已移除");

                if (!options.KeepUserData)
                {
                    progress.Stage(5, "删除用户数据");
                    DeleteUserData(progress, installDir);
                }
                else
                {
                    progress.Log("已保留用户数据：");
                    foreach (string dir in UserDataDirectories)
                        if (Directory.Exists(dir)) progress.Log("  " + dir);
                    string portable = Path.Combine(installDir, "userData");
                    if (Directory.Exists(portable)) progress.Log("  " + portable);
                }

                ScheduleSelfDelete(installDir);
                progress.Percent(100, "卸载完成");
                SetupLog.Write("========== 卸载成功 ==========");
                result.Success = true;
                result.DataDeleted = !options.KeepUserData;
                return result;
            }
            catch (Exception ex)
            {
                SetupLog.Error("卸载失败", ex);
                result.Success = false;
                result.Error = ex.Message;
                return result;
            }
        }

        private static void DeleteUserData(IUninstallProgress progress, string installDir)
        {
            foreach (string dir in UserDataDirectories)
            {
                if (!Directory.Exists(dir)) continue;
                try
                {
                    progress.Log("删除用户数据：" + dir);
                    Directory.Delete(FileOps.LongPath(dir), true);
                }
                catch (Exception ex)
                {
                    SetupLog.Error("删除用户数据失败：" + dir, ex);
                }
            }

            // 新版把配置/缓存收口到安装目录下的 userData（见 portable-paths.ts），
            // 选择“删除用户数据”时一并清掉，否则残留会阻止安装目录被移除。
            string portable = Path.Combine(installDir, "userData");
            if (!Directory.Exists(portable)) return;
            try
            {
                progress.Log("删除用户数据：" + portable);
                Directory.Delete(FileOps.LongPath(portable), true);
            }
            catch (Exception ex)
            {
                SetupLog.Error("删除用户数据失败：" + portable, ex);
            }
        }

        private static string SafeCombine(string root, string relative)
        {
            try
            {
                if (Path.IsPathRooted(relative)) return null;
                string full = Path.GetFullPath(Path.Combine(root, relative));
                if (!FileOps.IsSubPath(full, root)) return null;
                return full;
            }
            catch
            {
                return null;
            }
        }

        private static void DeleteDirectoryBestEffort(string dir)
        {
            try
            {
                Directory.Delete(FileOps.LongPath(dir), true);
            }
            catch (Exception ex)
            {
                SetupLog.Error("删除安装目录未完全成功", ex);
            }
        }

        /// <summary>卸载器无法删除自身：延迟 2 秒后由 cmd 删除自身并移除空目录。</summary>
        private static void ScheduleSelfDelete(string installDir)
        {
            try
            {
                string self = Application.ExecutablePath;
                string cmdPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "cmd.exe");
                string arguments = "/d /c ping 127.0.0.1 -n 3 >nul & del /f /q " + FileOps.Quote(self) +
                    " & rmdir " + FileOps.Quote(installDir);
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = cmdPath;
                psi.Arguments = arguments;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
                SetupLog.Write("已安排卸载器自删除。");
            }
            catch (Exception ex)
            {
                SetupLog.Error("安排自删除失败", ex);
            }
        }

        private static UninstallResult Cancelled(UninstallResult result, string message)
        {
            result.Success = false;
            result.Cancelled = true;
            result.Error = message;
            SetupLog.Write(message);
            return result;
        }
    }
}
