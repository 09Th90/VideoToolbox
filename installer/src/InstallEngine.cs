// @version 4.22.5

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Threading;

namespace VideoToolbox.Setup
{
    internal sealed class InstallOptions
    {
        public string InstallDir = string.Empty;
        public bool DesktopShortcut = true;
        public bool StartMenuShortcut = true;
        public bool LinkEngine;
        public string EngineRoot = string.Empty;
        public bool Silent;
        public bool Elevated;
    }

    internal sealed class InstallResult
    {
        public bool Success;
        public bool Cancelled;
        public string Error = string.Empty;
        public string Warning = string.Empty;
        public InstallReceipt Receipt;
        public long PayloadBytes;
        public int FileCount;
    }

    internal interface IInstallProgress
    {
        bool Cancelled { get; }
        void Stage(int index, string text);
        void Percent(int percent, string detail);
        void Log(string line);
        bool ConfirmCloseApp(IList<string> running);
    }

    /// <summary>安装主流程：校验 → 关闭旧进程 → 解包 → 快捷方式 → 引擎联接 → 注册表/回执。</summary>
    internal static class InstallEngine
    {
        public static InstallResult Run(InstallOptions options, IInstallProgress progress)
        {
            InstallResult result = new InstallResult();
            string exePath = System.Windows.Forms.Application.ExecutablePath;
            string installDir = FileOps.NormalizeDir(options.InstallDir);

            try
            {
                SetupLog.Write("========== 开始安装 ==========");
                SetupLog.Write("安装包：" + exePath);
                SetupLog.Write("安装目录：" + installDir);
                SetupLog.Write("系统：Windows " + Environment.OSVersion.Version + " / 64位=" + Environment.Is64BitOperatingSystem);
                SetupLog.Write("管理员权限：" + options.Elevated);

                if (installDir.Length == 0)
                    throw new InvalidOperationException("安装目录为空。");
                if (FileOps.IsRootDirectory(installDir))
                    throw new InvalidOperationException("不能直接安装到磁盘根目录，请选择子目录。");
                if (IsPythonInstallDirectory(installDir))
                    throw new InvalidOperationException("目标目录是原 Python 版视频工具箱的安装目录，请为 TypeScript 版选择新目录。");

                progress.Stage(0, "准备安装");
                progress.Percent(0, "读取安装包信息");

                PayloadInfo payload = Payload.Read(exePath);
                result.PayloadBytes = payload.UncompressedBytes;
                result.FileCount = payload.FileCount;
                SetupLog.Write("载荷：" + FileOps.FormatBytes(payload.Length) + "，解包后 " +
                    FileOps.FormatBytes(payload.UncompressedBytes) + "，" + payload.FileCount + " 个文件");

                long free = FileOps.GetFreeBytes(installDir);
                if (free >= 0 && free < payload.UncompressedBytes + 32L * 1024 * 1024)
                    throw new InvalidOperationException("目标磁盘可用空间不足：需要约 " +
                        FileOps.FormatBytes(payload.UncompressedBytes + 32L * 1024 * 1024) +
                        "，当前可用 " + FileOps.FormatBytes(free) + "。");

                progress.Percent(2, "校验安装包完整性");
                Payload.Verify(exePath, payload, delegate(int p, string detail)
                {
                    progress.Percent(2 + p * 3 / 100, detail);
                });
                if (progress.Cancelled) return Cancelled(result);

                // 关闭安装目录下正在运行的旧版本（含 ffmpeg / Python 子进程）。
                List<System.Diagnostics.Process> running = ProcessGuard.FindRunning(installDir);
                if (running.Count > 0)
                {
                    List<string> names = new List<string>();
                    foreach (System.Diagnostics.Process p in running)
                    {
                        try { names.Add(p.ProcessName + " (" + p.Id + ")"); }
                        catch { names.Add("视频工具箱"); }
                    }
                    foreach (System.Diagnostics.Process p in running) { try { p.Dispose(); } catch { } }

                    if (!progress.ConfirmCloseApp(names))
                        return CancelledWith(result, "已取消：需要关闭正在运行的视频工具箱。");

                    progress.Log("正在关闭旧版本进程…");
                    if (!ProcessGuard.CloseRunning(installDir, progress.Log))
                        throw new InvalidOperationException("无法关闭正在运行的视频工具箱，请手动退出后重试。");
                }

                progress.Stage(1, "写入程序文件");
                progress.Percent(5, "创建安装目录");
                Directory.CreateDirectory(installDir);
                VerifyWritable(installDir);

                InstallReceipt oldReceipt = InstallReceipt.Load(installDir);
                InstallReceipt receipt = new InstallReceipt();
                receipt.InstallDir = installDir;
                receipt.Version = BuildInfo.Version;
                receipt.InstalledAt = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss", CultureInfo.InvariantCulture);

                ExtractPayload(exePath, payload, installDir, receipt, progress);

                // 清理旧版本遗留、且新版本不再分发的程序文件；用户自建文件不在回执内，保持原样。
                if (oldReceipt != null)
                {
                    HashSet<string> current = new HashSet<string>(receipt.Files, StringComparer.OrdinalIgnoreCase);
                    foreach (string oldFile in oldReceipt.Files)
                    {
                        if (current.Contains(oldFile)) continue;
                        string path = SafeCombine(installDir, oldFile);
                        if (path != null) FileOps.DeleteFileQuiet(path);
                    }
                }
                progress.Percent(78, "程序文件写入完成");

                if (progress.Cancelled) return Cancelled(result);

                progress.Stage(2, "创建快捷方式");
                string exeTarget = Path.Combine(installDir, BuildInfo.ExeName);
                string uninstaller = Path.Combine(installDir, BuildInfo.UninstallerName);
                CreateShortcuts(options, receipt, exeTarget, uninstaller);

                progress.Stage(3, "关联 Python 引擎");
                string engineWarning = ApplyEngineLink(options, receipt, installDir, oldReceipt);

                progress.Stage(4, "注册安装信息");
                receipt.Save();
                RegistryOps.WriteUninstallEntry(receipt, payload.UncompressedBytes);

                // 清理旧版快捷方式（不在本次回执里的）
                if (oldReceipt != null)
                {
                    HashSet<string> currentLinks = new HashSet<string>(receipt.Shortcuts, StringComparer.OrdinalIgnoreCase);
                    foreach (string link in oldReceipt.Shortcuts)
                    {
                        if (!currentLinks.Contains(link)) Shortcuts.Delete(link);
                    }
                }

                Native.NotifyShellChanged();
                progress.Percent(100, "安装完成");
                SetupLog.Write("========== 安装成功 ==========");

                result.Success = true;
                result.Receipt = receipt;
                result.Warning = engineWarning;
                return result;
            }
            catch (OperationCanceledException)
            {
                return Cancelled(result);
            }
            catch (Exception ex)
            {
                SetupLog.Error("安装失败", ex);
                result.Success = false;
                result.Error = ex.Message;
                return result;
            }
        }

        private static bool IsPythonInstallDirectory(string dir)
        {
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

        private static void VerifyWritable(string dir)
        {
            string probe = Path.Combine(dir, ".vt-write-probe-" + Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                using (FileStream fs = new FileStream(probe, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    fs.WriteByte(0);
                }
            }
            catch (UnauthorizedAccessException)
            {
                throw new InvalidOperationException("当前用户没有写入该目录的权限，请换一个目录或以管理员身份运行。");
            }
            finally
            {
                try { if (File.Exists(probe)) File.Delete(probe); }
                catch { }
            }
        }

        private static void ExtractPayload(string exePath, PayloadInfo info, string installDir,
            InstallReceipt receipt, IInstallProgress progress)
        {
            long total = info.UncompressedBytes;
            if (total <= 0) total = 1;
            long done = 0;
            DateTime lastReport = DateTime.MinValue;
            int lastPercent = -1;
            byte[] buffer = new byte[128 * 1024];

            Payload.SubStream sub;
            using (ZipArchive archive = Payload.Open(exePath, info, out sub))
            {
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    if (progress.Cancelled) throw new OperationCanceledException("安装已取消。");

                    string name = entry.FullName.Replace('/', '\\');
                    if (name.Length == 0) continue;
                    if (name.EndsWith("\\", StringComparison.Ordinal))
                    {
                        string dir = SafeCombine(installDir, name.TrimEnd('\\'));
                        if (dir != null) Directory.CreateDirectory(FileOps.LongPath(dir));
                        continue;
                    }

                    string destination = SafeCombine(installDir, name);
                    if (destination == null)
                        throw new InvalidDataException("安装包包含非法路径：" + name);

                    string longDestination = FileOps.LongPath(destination);
                    string parent = Path.GetDirectoryName(destination);
                    if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(FileOps.LongPath(parent));

                    if (File.Exists(longDestination))
                    {
                        try { File.SetAttributes(longDestination, FileAttributes.Normal); }
                        catch { }
                    }

                    using (Stream source = entry.Open())
                    using (FileStream target = new FileStream(longDestination, FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        int read;
                        while ((read = source.Read(buffer, 0, buffer.Length)) > 0)
                        {
                            target.Write(buffer, 0, read);
                            done += read;
                            if (progress.Cancelled) throw new OperationCanceledException("安装已取消。");

                            DateTime now = DateTime.Now;
                            int percent = 5 + (int)Math.Min(70, done * 70 / total);
                            if (percent != lastPercent || (now - lastReport).TotalMilliseconds > 180)
                            {
                                lastPercent = percent;
                                lastReport = now;
                                progress.Percent(percent, name);
                            }
                        }
                    }

                    try
                    {
                        if (entry.LastWriteTime.Year > 1980)
                            File.SetLastWriteTime(longDestination, entry.LastWriteTime.LocalDateTime);
                    }
                    catch { }

                    receipt.Files.Add(name);
                }
            }
            progress.Percent(77, "正在收尾程序文件");
        }

        private static void CreateShortcuts(InstallOptions options, InstallReceipt receipt,
            string exeTarget, string uninstaller)
        {
            string desktop = Path.Combine(Shortcuts.DesktopDirectory, BuildInfo.ProductName + ".lnk");
            if (options.DesktopShortcut)
            {
                if (Shortcuts.Create(desktop, exeTarget, string.Empty, Path.GetDirectoryName(exeTarget),
                    exeTarget, BuildInfo.Description))
                    receipt.Shortcuts.Add(desktop);
            }
            else
            {
                Shortcuts.Delete(desktop);
            }

            string startFolder = Shortcuts.StartMenuFolder;
            string startApp = Path.Combine(startFolder, BuildInfo.ProductName + ".lnk");
            string startUninstall = Path.Combine(startFolder, "卸载" + BuildInfo.ProductName + ".lnk");
            if (options.StartMenuShortcut)
            {
                Directory.CreateDirectory(startFolder);
                if (Shortcuts.Create(startApp, exeTarget, string.Empty, Path.GetDirectoryName(exeTarget),
                    exeTarget, BuildInfo.Description))
                    receipt.Shortcuts.Add(startApp);
                if (Shortcuts.Create(startUninstall, uninstaller, "/uninstall", Path.GetDirectoryName(exeTarget),
                    exeTarget, "卸载" + BuildInfo.ProductName))
                    receipt.Shortcuts.Add(startUninstall);
            }
            else
            {
                Shortcuts.Delete(startApp);
                Shortcuts.Delete(startUninstall);
                try
                {
                    if (Directory.Exists(startFolder) && Directory.GetFileSystemEntries(startFolder).Length == 0)
                        Directory.Delete(startFolder, false);
                }
                catch { }
            }
        }

        private static string ApplyEngineLink(InstallOptions options, InstallReceipt receipt,
            string installDir, InstallReceipt oldReceipt)
        {
            string warning = string.Empty;
            if (options.LinkEngine && !string.IsNullOrEmpty(options.EngineRoot))
            {
                string error = EngineLink.Link(installDir, options.EngineRoot);
                if (error.Length == 0)
                {
                    receipt.EngineLinked = true;
                    receipt.EngineRoot = FileOps.NormalizeDir(options.EngineRoot);
                    SetupLog.Write("已关联 Python 引擎：" + receipt.EngineRoot);
                }
                else
                {
                    warning = error;
                    SetupLog.Write("引擎关联失败（不影响程序安装）：" + error);
                }
            }
            else
            {
                if (oldReceipt != null && oldReceipt.EngineLinked)
                    EngineLink.Unlink(installDir);
                receipt.EngineLinked = false;
                receipt.EngineRoot = string.Empty;
            }
            return warning;
        }

        private static string SafeCombine(string root, string relative)
        {
            try
            {
                if (Path.IsPathRooted(relative)) return null;
                string[] parts = relative.Split('\\');
                foreach (string part in parts)
                {
                    if (part == ".." || part.IndexOf(':') >= 0) return null;
                }
                string full = Path.GetFullPath(Path.Combine(root, relative));
                if (!FileOps.IsSubPath(full, root)) return null;
                return full;
            }
            catch
            {
                return null;
            }
        }

        private static InstallResult Cancelled(InstallResult result)
        {
            result.Success = false;
            result.Cancelled = true;
            result.Error = "安装已取消。";
            SetupLog.Write("安装已取消。");
            return result;
        }

        private static InstallResult CancelledWith(InstallResult result, string message)
        {
            result.Success = false;
            result.Cancelled = true;
            result.Error = message;
            SetupLog.Write(message);
            return result;
        }
    }
}
