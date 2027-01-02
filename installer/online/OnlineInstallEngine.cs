using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Text;

namespace VideoToolbox.Setup
{
    internal sealed class InstallOptions
    {
        public string InstallDir = string.Empty;
        public string RepoUrl = BuildInfo.DefaultRepoUrl;
        public string GitRef = BuildInfo.DefaultGitRef;
        /// <summary>跳过校准内核运行时校验与 pyvenv.cfg 重定位（/SKIPRUNTIME，.runtime 文件仍随程序本体复制）。</summary>
        public bool SkipRuntime;
        public bool RunBuild = true;
        public bool DesktopShortcut = true;
        public bool StartMenuShortcut = true;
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
        public long DeployedBytes;
        public int FileCount;
        public string SourceMethod = string.Empty;
        public bool PortableNodeInstalled;
        public bool RuntimeInstalled;
        public string RuntimeStatus = string.Empty;
    }

    internal interface IInstallProgress
    {
        bool Cancelled { get; }
        void Stage(int index, string text);
        void Percent(int percent, string detail);
        void Log(string line);
        bool ConfirmCloseApp(IList<string> running);
    }

    /// <summary>轻量化零环境在线安装引擎：从 GitHub 拉取源码，按需自动引导便携版 Node.js，不附带本地模型。</summary>
    internal static class OnlineInstallEngine
    {
        private const string PortableNodeVersion = "v24.22.3";
        private static readonly string[] ExcludedDirNames = new string[]
        {
            "asr_model",
            "live_model",
            "ms-playwright",
            "mihomo",
            "__pycache__"
        };

        public static InstallResult Run(InstallOptions options, IInstallProgress progress)
        {
            InstallResult result = new InstallResult();
            string installDir = FileOps.NormalizeDir(options.InstallDir);
            string repoUrl = (options.RepoUrl ?? string.Empty).Trim().TrimEnd('/');
            string gitRef = (options.GitRef ?? string.Empty).Trim();
            if (repoUrl.Length == 0) repoUrl = BuildInfo.DefaultRepoUrl;
            if (gitRef.Length == 0) gitRef = BuildInfo.DefaultGitRef;

            try
            {
                // .NET Framework 4.x 强制启用 TLS 1.2 访问 GitHub 与 nodejs.org
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768 | SecurityProtocolType.Tls;
                ServicePointManager.Expect100Continue = false;

                SetupLog.Write("========== 开始在线安装 ==========");
                SetupLog.Write("仓库：" + repoUrl);
                SetupLog.Write("版本/分支：" + gitRef);
                SetupLog.Write("安装目录：" + installDir);
                SetupLog.Write("构建程序：" + options.RunBuild);
                SetupLog.Write("系统：Windows " + Environment.OSVersion.Version + " / 64位=" + Environment.Is64BitOperatingSystem);

                if (installDir.Length == 0)
                    throw new InvalidOperationException("安装目录为空。");
                if (FileOps.IsRootDirectory(installDir))
                    throw new InvalidOperationException("不能直接安装到磁盘根目录，请选择子目录。");
                if (IsPythonInstallDirectory(installDir))
                    throw new InvalidOperationException("目标目录是原 Python 版视频工具箱的安装目录，请为 TypeScript 版选择新目录。");

                progress.Stage(0, "准备安装");
                progress.Percent(2, "检查安装目录与运行进程");

                List<Process> running = ProcessGuard.FindRunning(installDir);
                if (running.Count > 0)
                {
                    List<string> names = new List<string>();
                    foreach (Process p in running)
                    {
                        try { names.Add(p.ProcessName + " (" + p.Id + ")"); }
                        catch { names.Add("视频工具箱"); }
                    }
                    foreach (Process p in running) { try { p.Dispose(); } catch { } }

                    if (!progress.ConfirmCloseApp(names))
                        return CancelledWith(result, "已取消：需要关闭正在运行的视频工具箱。");

                    progress.Log("正在关闭旧版本进程…");
                    if (!ProcessGuard.CloseRunning(installDir, progress.Log))
                        throw new InvalidOperationException("无法关闭正在运行的视频工具箱，请手动退出后重试。");
                }

                Directory.CreateDirectory(installDir);
                VerifyWritable(installDir);
                if (progress.Cancelled) return Cancelled(result);

                InstallReceipt oldReceipt = InstallReceipt.Load(installDir);
                InstallReceipt receipt = new InstallReceipt();
                receipt.InstallDir = installDir;
                receipt.Version = BuildInfo.Version;
                receipt.InstalledAt = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss", CultureInfo.InvariantCulture);
                string warning = string.Empty;

                // 阶段 1：拉取 GitHub 源码（无 Git 环境自动回退 HTTPS ZIP 归档）
                progress.Stage(1, "从 GitHub 拉取程序源码");
                progress.Percent(6, "连接 GitHub 仓库");
                progress.Log("源仓库：" + repoUrl + " @ " + gitRef);
                progress.Log("策略：仅部署程序本身，不拉取/不附带本地模型；零环境自动引导。");

                string tempStage = Path.Combine(Path.GetTempPath(), "vt-online-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(tempStage);
                try
                {
                    string gitExe = FindGitExecutable();
                    if (!string.IsNullOrEmpty(gitExe))
                    {
                        progress.Log("检测到 Git：" + gitExe + "，优先使用 shallow clone 拉取…");
                        try
                        {
                            CloneWithGit(gitExe, repoUrl, gitRef, tempStage, progress);
                            result.SourceMethod = "git-clone";
                        }
                        catch (OperationCanceledException) { throw; }
                        catch (Exception gitEx)
                        {
                            SetupLog.Error("git clone 失败，回退到 GitHub 归档 ZIP", gitEx);
                            progress.Log("Git 拉取失败（" + gitEx.Message + "），正在回退到 GitHub ZIP 归档下载…");
                            CleanDirectoryQuiet(tempStage);
                            Directory.CreateDirectory(tempStage);
                            DownloadAndExtractArchive(repoUrl, gitRef, tempStage, progress);
                            result.SourceMethod = "github-zip";
                        }
                    }
                    else
                    {
                        progress.Log("未检测到 Git，零环境模式：直接通过 HTTPS 下载 GitHub ZIP 归档…");
                        DownloadAndExtractArchive(repoUrl, gitRef, tempStage, progress);
                        result.SourceMethod = "github-zip";
                    }

                    if (progress.Cancelled) return Cancelled(result);

                    progress.Percent(42, "写入程序文件到安装目录");
                    long bytesCopied = 0;
                    int filesCopied = 0;
                    CopyProgramFiles(tempStage, installDir, receipt, progress, ref filesCopied, ref bytesCopied);
                    result.FileCount = filesCopied;
                    result.DeployedBytes = bytesCopied;
                    progress.Log("已部署 " + filesCopied + " 个程序文件（" + FileOps.FormatBytes(bytesCopied) + "）。");
                }
                finally
                {
                    CleanDirectoryQuiet(tempStage);
                }

                // 阶段 1.5：校验校准内核运行时 —— 内核源码 vendor/hermes-agent 与运行时（独立 Python 3.14 + hermes-venv）
                // 直接以展开目录 .runtime 随程序本体入库，随源码一起复制到安装目录；不使用压缩包/清单，也不联网下载。
                // 这里只做程序根内结构校验，并把 venv 的 pyvenv.cfg home 重定位为本机 <安装目录>\.runtime\python\<基线目录>。
                if (options.SkipRuntime)
                {
                    receipt.RuntimeState = "skipped";
                    result.RuntimeStatus = receipt.RuntimeState;
                    progress.Log("已按选项跳过校准内核运行时校验与重定位（.runtime 仍随程序本体部署）；字幕校准页可能不可用，其余功能不受影响。");
                }
                else
                {
                    progress.Percent(46, "校验校准内核运行时");
                    try
                    {
                        progress.Log("正在校验程序本体携带的校准内核运行时（.runtime）…");
                        PrepareRuntime(installDir, progress);
                        receipt.RuntimeState = "installed";
                        result.RuntimeInstalled = true;
                        result.RuntimeStatus = receipt.RuntimeState;
                        progress.Log("校准内核运行时已就绪：" + Path.Combine(installDir, RuntimeDirName));
                    }
                    catch (OperationCanceledException) { throw; }
                    catch (Exception rtEx)
                    {
                        SetupLog.Error("校准内核运行时校验失败", rtEx);
                        receipt.RuntimeState = "failed: " + rtEx.Message;
                        result.RuntimeStatus = receipt.RuntimeState;
                        string rtWarn = "校准内核运行时校验失败，校准页暂不可用（" + rtEx.Message + "）。程序本体已部署完成；可重新运行安装器修复，或按安装说明确认程序根 .runtime 目录完整（含 python 与 hermes-venv）。";
                        warning = string.IsNullOrEmpty(warning) ? rtWarn : warning + " " + rtWarn;
                        progress.Log("[警告] " + rtWarn);
                    }
                }

                // 写入内置卸载器与轻量化启动脚本
                string uninstallerPath = Path.Combine(installDir, BuildInfo.UninstallerName);
                WriteEmbeddedUninstaller(uninstallerPath);
                receipt.Files.Add(BuildInfo.UninstallerName);

                string launcherPath = WriteLauncherScript(installDir, repoUrl, gitRef);
                receipt.Files.Add(Path.GetFileName(launcherPath));

                if (progress.Cancelled) return Cancelled(result);

                // 阶段 2：配置运行环境（零环境时自动下载便携版 Node.js 到 .tools\node-portable）
                progress.Stage(2, "配置运行环境与构建");
                if (options.RunBuild)
                {
                    string nodeExe = FindNodeExecutable(installDir);
                    if (string.IsNullOrEmpty(nodeExe))
                    {
                        progress.Log("未检测到系统 Node.js，零环境模式：自动下载官方便携版 Node.js " + PortableNodeVersion + " 到安装目录…");
                        progress.Percent(50, "正在下载便携版 Node.js " + PortableNodeVersion + "…");
                        try
                        {
                            nodeExe = BootstrapPortableNode(installDir, progress);
                            result.PortableNodeInstalled = true;
                            progress.Log("便携版 Node.js 就绪：" + nodeExe + "（不修改系统环境变量）");
                        }
                        catch (OperationCanceledException) { throw; }
                        catch (Exception nodeEx)
                        {
                            SetupLog.Error("便携版 Node.js 引导失败", nodeEx);
                            warning = "未能自动下载便携版 Node.js（" + nodeEx.Message + "）。源码已部署完成；安装 Node.js 24 LTS 后双击桌面快捷方式即可自动完成构建与启动。";
                            progress.Log("[警告] " + warning);
                        }
                    }

                    string npmCmd = FindNpmCommand(nodeExe);
                    if (!string.IsNullOrEmpty(nodeExe) && !string.IsNullOrEmpty(npmCmd))
                    {
                        progress.Log("使用 Node.js：" + nodeExe);
                        progress.Percent(62, "正在安装 npm 依赖（不含本地模型）…");
                        int installCode = RunProcessLogged(npmCmd, "install --no-audit --no-fund", installDir, Path.GetDirectoryName(nodeExe), progress);
                        if (installCode != 0)
                        {
                            warning = "npm install 返回退出码 " + installCode + "。源码已部署完成，可稍后双击桌面快捷方式重试。";
                            progress.Log("[警告] " + warning);
                        }
                        else
                        {
                            if (progress.Cancelled) return Cancelled(result);
                            string electronInstallJs = Path.Combine(installDir, "node_modules", "electron", "install.js");
                            string electronPathTxt = Path.Combine(installDir, "node_modules", "electron", "path.txt");
                            if (File.Exists(electronInstallJs) && !File.Exists(electronPathTxt))
                            {
                                progress.Log("正在准备 Electron 运行时…");
                                progress.Percent(70, "正在下载 Electron 运行时…");
                                int electronCode = RunProcessLogged(nodeExe, "\"" + electronInstallJs + "\"", installDir, Path.GetDirectoryName(nodeExe), progress);
                                if (electronCode != 0)
                                {
                                    warning = "Electron 运行时准备返回退出码 " + electronCode + "。源码与依赖已就绪，可稍后双击桌面快捷方式重试。";
                                    progress.Log("[警告] " + warning);
                                }
                            }
                            if (progress.Cancelled) return Cancelled(result);
                            progress.Percent(76, "正在构建桌面客户端…");
                            int buildCode = RunProcessLogged(npmCmd, "run build", installDir, Path.GetDirectoryName(nodeExe), progress);
                            if (buildCode != 0)
                            {
                                warning = "npm run build 返回退出码 " + buildCode + "。源码与依赖已就绪，可双击快捷方式重试。";
                                progress.Log("[警告] " + warning);
                            }
                            else
                            {
                                progress.Log("程序依赖安装与构建完成。");
                                progress.Percent(86, "客户端构建完成");
                            }
                        }
                    }
                }
                else
                {
                    progress.Log("已按选项跳过依赖安装与构建。");
                    progress.Percent(82, "已跳过依赖安装与构建");
                }

                if (progress.Cancelled) return Cancelled(result);

                // 阶段 3：创建快捷方式
                progress.Stage(3, "创建快捷方式");
                progress.Percent(90, "创建桌面与开始菜单快捷方式");
                CreateShortcuts(options, receipt, launcherPath, uninstallerPath);

                // 阶段 4：注册安装信息与回执
                progress.Stage(4, "注册安装信息");
                progress.Percent(95, "写入回执与卸载注册表");
                receipt.Save();
                RegistryOps.WriteUninstallEntry(receipt, Math.Max(result.DeployedBytes, 1024 * 1024));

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
                SetupLog.Write("========== 在线安装成功 ==========");

                result.Success = true;
                result.Receipt = receipt;
                result.Warning = warning;
                return result;
            }
            catch (OperationCanceledException)
            {
                return Cancelled(result);
            }
            catch (Exception ex)
            {
                SetupLog.Error("在线安装失败", ex);
                result.Success = false;
                result.Error = ex.Message;
                return result;
            }
        }

        private const string RuntimeDirName = ".runtime";

        /// <summary>
        /// 校验程序本体携带的展开运行时 .runtime（独立 Python + hermes-venv）并把 venv 的 pyvenv.cfg home
        /// 重定位到当前安装目录。运行时随源码一起复制，不涉及任何压缩包、清单或联网下载。
        /// </summary>
        private static void PrepareRuntime(string installDir, IInstallProgress progress)
        {
            string runtimeRoot = Path.Combine(installDir, RuntimeDirName);
            string venvDir = Path.Combine(runtimeRoot, "hermes-venv");
            string venvPython = Path.Combine(venvDir, "Scripts", "python.exe");
            if (!File.Exists(FileOps.LongPath(venvPython)))
                throw new InvalidOperationException("程序本体缺少内置校准内核运行时：.runtime\\hermes-venv\\Scripts\\python.exe");

            string cfgPath = Path.Combine(venvDir, "pyvenv.cfg");
            if (!File.Exists(FileOps.LongPath(cfgPath)))
                throw new InvalidOperationException("程序本体缺少内置校准内核运行时配置：.runtime\\hermes-venv\\pyvenv.cfg");

            string basePython = FindBasePythonDir(Path.Combine(runtimeRoot, "python"));
            if (string.IsNullOrEmpty(basePython))
                throw new InvalidOperationException("程序本体缺少内置校准内核基线 Python：.runtime\\python\\<版本>\\python.exe");

            RewriteVenvHome(cfgPath, basePython, progress);
            progress.Log("校准内核运行时结构校验通过：" + runtimeRoot);
        }

        private static string FindBasePythonDir(string pythonRoot)
        {
            if (!Directory.Exists(FileOps.LongPath(pythonRoot))) return string.Empty;
            foreach (string dir in Directory.GetDirectories(FileOps.LongPath(pythonRoot)))
            {
                if (File.Exists(FileOps.LongPath(Path.Combine(dir, "python.exe")))) return dir;
            }
            return string.Empty;
        }

        private static void RewriteVenvHome(string cfgPath, string basePython, IInstallProgress progress)
        {
            string[] lines = File.ReadAllLines(FileOps.LongPath(cfgPath), Encoding.UTF8);
            StringBuilder sb = new StringBuilder();
            bool replaced = false;
            foreach (string line in lines)
            {
                string l = line.TrimEnd('\r');
                int eq = l.IndexOf('=');
                if (!replaced && eq > 0 && string.Equals(l.Substring(0, eq).Trim(), "home", StringComparison.OrdinalIgnoreCase))
                {
                    sb.Append("home = ").Append(basePython).Append("\r\n");
                    replaced = true;
                }
                else
                {
                    sb.Append(l).Append("\r\n");
                }
            }
            if (!replaced) sb.Insert(0, "home = " + basePython + "\r\n");
            File.WriteAllText(FileOps.LongPath(cfgPath), sb.ToString(), new UTF8Encoding(false));
            SetupLog.Write("已重定位内置运行时 venv：home = " + basePython);
            progress.Log("已重定位内置运行时 venv：home = " + basePython);
        }

        private static string BootstrapPortableNode(string installDir, IInstallProgress progress)
        {
            string arch = Environment.Is64BitOperatingSystem ? "x64" : "x86";
            string folderName = "node-" + PortableNodeVersion + "-win-" + arch;
            string nodeUrl = "https://nodejs.org/dist/" + PortableNodeVersion + "/" + folderName + ".zip";
            string toolsDir = Path.Combine(installDir, ".tools");
            string targetDir = Path.Combine(toolsDir, "node-portable");
            string zipPath = Path.Combine(Path.GetTempPath(), "vt-node-" + Guid.NewGuid().ToString("N") + ".zip");

            Directory.CreateDirectory(toolsDir);
            try
            {
                progress.Log("下载便携版 Node.js：" + nodeUrl);
                DownloadFile(nodeUrl, zipPath, progress, 50, 8);
                progress.Percent(58, "解压便携版 Node.js…");

                CleanDirectoryQuiet(targetDir);
                Directory.CreateDirectory(targetDir);
                using (ZipArchive archive = ZipFile.OpenRead(zipPath))
                {
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        if (progress.Cancelled) throw new OperationCanceledException("安装已取消。");
                        string full = entry.FullName.Replace('\\', '/');
                        int slash = full.IndexOf('/');
                        if (slash < 0 || slash == full.Length - 1) continue;
                        string rel = full.Substring(slash + 1).Replace('/', '\\');
                        if (rel.Length == 0) continue;
                        if (rel.EndsWith("\\", StringComparison.Ordinal))
                        {
                            string d = SafeCombine(targetDir, rel.TrimEnd('\\'));
                            if (d != null) Directory.CreateDirectory(FileOps.LongPath(d));
                            continue;
                        }
                        string target = SafeCombine(targetDir, rel);
                        if (target == null) continue;
                        string parent = Path.GetDirectoryName(target);
                        if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(FileOps.LongPath(parent));
                        using (Stream src = entry.Open())
                        using (FileStream dst = new FileStream(FileOps.LongPath(target), FileMode.Create, FileAccess.Write, FileShare.None))
                        {
                            src.CopyTo(dst);
                        }
                    }
                }
                string nodeExe = Path.Combine(targetDir, "node.exe");
                if (!File.Exists(nodeExe))
                    throw new InvalidOperationException("解压后未找到 node.exe。");
                return nodeExe;
            }
            finally
            {
                try { if (File.Exists(zipPath)) File.Delete(zipPath); } catch { }
            }
        }

        private static bool IsPythonInstallDirectory(string dir)
        {
            try
            {
                return File.Exists(Path.Combine(dir, "src", "agent_cli.py")) &&
                    File.Exists(Path.Combine(dir, "tools", "python", "python.exe"));
            }
            catch { return false; }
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
                try { if (File.Exists(probe)) File.Delete(probe); } catch { }
            }
        }

        private static string FindGitExecutable()
        {
            string fromPath = FindOnPath("git.exe");
            if (!string.IsNullOrEmpty(fromPath)) return fromPath;
            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Git", "cmd", "git.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Git", "bin", "git.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Git", "cmd", "git.exe")
            };
            foreach (string c in candidates) { if (File.Exists(c)) return c; }
            return string.Empty;
        }

        private static string FindNodeExecutable(string installDir)
        {
            string portable = Path.Combine(installDir, ".tools", "node-portable", "node.exe");
            if (File.Exists(portable)) return portable;

            string localTools = Path.Combine(installDir, ".tools");
            if (Directory.Exists(localTools))
            {
                try
                {
                    foreach (string dir in Directory.GetDirectories(localTools, "node-*"))
                    {
                        string candidate = Path.Combine(dir, "node.exe");
                        if (File.Exists(candidate)) return candidate;
                    }
                }
                catch { }
            }

            string fromPath = FindOnPath("node.exe");
            if (!string.IsNullOrEmpty(fromPath)) return fromPath;
            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe")
            };
            foreach (string c in candidates) { if (File.Exists(c)) return c; }
            return string.Empty;
        }

        private static string FindNpmCommand(string nodeExe)
        {
            if (!string.IsNullOrEmpty(nodeExe))
            {
                string beside = Path.Combine(Path.GetDirectoryName(nodeExe), "npm.cmd");
                if (File.Exists(beside)) return beside;
            }
            return FindOnPath("npm.cmd");
        }

        private static string FindOnPath(string fileName)
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            foreach (string raw in pathEnv.Split(';'))
            {
                string dir = raw.Trim();
                if (dir.Length == 0) continue;
                try
                {
                    string candidate = Path.Combine(dir, fileName);
                    if (File.Exists(candidate)) return candidate;
                }
                catch { }
            }
            return string.Empty;
        }

        private static void CloneWithGit(string gitExe, string repoUrl, string gitRef, string stageDir, IInstallProgress progress)
        {
            string cloneUrl = repoUrl.EndsWith(".git", StringComparison.OrdinalIgnoreCase) ? repoUrl : repoUrl + ".git";
            string args = "clone --depth 1 --branch " + QuoteArg(gitRef) + " " + QuoteArg(cloneUrl) + " " + QuoteArg(stageDir);
            progress.Log("执行：git " + args);
            progress.Percent(14, "正在拉取 GitHub 仓库（" + gitRef + "）…");

            int code = RunProcessLogged(gitExe, args, Path.GetDirectoryName(stageDir), null, progress);
            if (code != 0) throw new InvalidOperationException("git clone 退出码 " + code);
            progress.Percent(38, "GitHub 仓库拉取完成");
        }

        private static void DownloadAndExtractArchive(string repoUrl, string gitRef, string stageDir, IInstallProgress progress)
        {
            string normalized = repoUrl.EndsWith(".git", StringComparison.OrdinalIgnoreCase)
                ? repoUrl.Substring(0, repoUrl.Length - 4)
                : repoUrl;

            string[] candidateUrls = new string[]
            {
                normalized + "/archive/refs/tags/" + Uri.EscapeDataString(gitRef) + ".zip",
                normalized + "/archive/refs/heads/" + Uri.EscapeDataString(gitRef) + ".zip",
                normalized + "/archive/" + Uri.EscapeDataString(gitRef) + ".zip"
            };

            string zipPath = Path.Combine(Path.GetTempPath(), "vt-repo-" + Guid.NewGuid().ToString("N") + ".zip");
            try
            {
                Exception lastError = null;
                bool downloaded = false;
                foreach (string url in candidateUrls)
                {
                    if (progress.Cancelled) throw new OperationCanceledException("安装已取消。");
                    try
                    {
                        progress.Log("尝试下载：" + url);
                        progress.Percent(12, "正在下载 GitHub 源码归档…");
                        DownloadFile(url, zipPath, progress, 12, 18);
                        downloaded = true;
                        break;
                    }
                    catch (OperationCanceledException) { throw; }
                    catch (Exception ex)
                    {
                        lastError = ex;
                        SetupLog.Write("下载候选地址失败：" + url + " -> " + ex.Message);
                    }
                }

                if (!downloaded)
                    throw new InvalidOperationException("无法从 GitHub 下载源码归档（" + gitRef + "）：" + (lastError != null ? lastError.Message : "未知错误"));

                progress.Percent(30, "正在解压源码归档…");
                ExtractGitHubZip(zipPath, stageDir, progress);
                progress.Percent(40, "源码归档解压完成");
            }
            finally
            {
                try { if (File.Exists(zipPath)) File.Delete(zipPath); } catch { }
            }
        }

        private static void DownloadFile(string url, string destination, IInstallProgress progress, int basePct, int spanPct)
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "GET";
            req.UserAgent = "VideoToolbox-OnlineInstaller/" + BuildInfo.Version;
            req.AllowAutoRedirect = true;
            req.Timeout = 60000;
            req.ReadWriteTimeout = 60000;

            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
            {
                if (resp.StatusCode != HttpStatusCode.OK)
                    throw new WebException("HTTP " + (int)resp.StatusCode + " " + resp.StatusDescription);

                long total = resp.ContentLength;
                long received = 0;
                int lastPercent = -1;
                byte[] buffer = new byte[64 * 1024];

                using (Stream input = resp.GetResponseStream())
                using (FileStream output = new FileStream(destination, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    int read;
                    while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        if (progress.Cancelled) throw new OperationCanceledException("安装已取消。");
                        output.Write(buffer, 0, read);
                        received += read;
                        if (total > 0)
                        {
                            int p = basePct + (int)(received * spanPct / total);
                            if (p != lastPercent)
                            {
                                lastPercent = p;
                                progress.Percent(p, "已下载 " + FileOps.FormatBytes(received) + " / " + FileOps.FormatBytes(total));
                            }
                        }
                        else if ((int)(received / (512 * 1024)) != lastPercent)
                        {
                            lastPercent = (int)(received / (512 * 1024));
                            progress.Percent(basePct + spanPct / 2, "已下载 " + FileOps.FormatBytes(received));
                        }
                    }
                }
            }
        }

        private static void ExtractGitHubZip(string zipPath, string stageDir, IInstallProgress progress)
        {
            using (ZipArchive archive = ZipFile.OpenRead(zipPath))
            {
                int count = archive.Entries.Count;
                int index = 0;
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    if (progress.Cancelled) throw new OperationCanceledException("安装已取消。");
                    index++;
                    string full = entry.FullName.Replace('\\', '/');
                    int slash = full.IndexOf('/');
                    if (slash < 0 || slash == full.Length - 1) continue;
                    string relative = full.Substring(slash + 1).Replace('/', '\\');
                    if (relative.Length == 0 || ShouldExcludeRelativePath(relative)) continue;

                    if (relative.EndsWith("\\", StringComparison.Ordinal))
                    {
                        string dir = SafeCombine(stageDir, relative.TrimEnd('\\'));
                        if (dir != null) Directory.CreateDirectory(FileOps.LongPath(dir));
                        continue;
                    }

                    string target = SafeCombine(stageDir, relative);
                    if (target == null) continue;
                    string parent = Path.GetDirectoryName(target);
                    if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(FileOps.LongPath(parent));

                    using (Stream src = entry.Open())
                    using (FileStream dst = new FileStream(FileOps.LongPath(target), FileMode.Create, FileAccess.Write, FileShare.None))
                    {
                        src.CopyTo(dst);
                    }

                    if (count > 0 && index % 100 == 0)
                    {
                        progress.Percent(30 + (int)(index * 10 / count), "解压中：" + index + " / " + count);
                    }
                }
            }
        }

        private static void CopyProgramFiles(string sourceDir, string installDir, InstallReceipt receipt,
            IInstallProgress progress, ref int fileCount, ref long totalBytes)
        {
            string[] files = Directory.GetFiles(sourceDir, "*", SearchOption.AllDirectories);
            int total = Math.Max(1, files.Length);
            int idx = 0;
            foreach (string srcFile in files)
            {
                if (progress.Cancelled) throw new OperationCanceledException("安装已取消。");
                idx++;
                string rel = srcFile.Substring(sourceDir.Length).TrimStart('\\', '/');
                if (rel.Length == 0) continue;
                if (ShouldExcludeRelativePath(rel)) continue;
                if (rel.StartsWith("userData\\", StringComparison.OrdinalIgnoreCase)) continue;

                string dstFile = SafeCombine(installDir, rel);
                if (dstFile == null) continue;
                string parent = Path.GetDirectoryName(dstFile);
                if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(FileOps.LongPath(parent));

                if (File.Exists(FileOps.LongPath(dstFile)))
                {
                    try { File.SetAttributes(FileOps.LongPath(dstFile), FileAttributes.Normal); } catch { }
                }
                File.Copy(FileOps.LongPath(srcFile), FileOps.LongPath(dstFile), true);
                FileInfo fi = new FileInfo(FileOps.LongPath(dstFile));
                totalBytes += fi.Length;
                fileCount++;
                // .runtime 文件量大，不逐条写入回执；卸载器按目录整体清理
                if (!rel.StartsWith(RuntimeDirName + "\\", StringComparison.OrdinalIgnoreCase))
                    receipt.Files.Add(rel);

                if (idx % 120 == 0 || idx == total)
                {
                    progress.Percent(42 + (int)(idx * 6 / total), "写入程序：" + idx + " / " + total);
                }
            }
        }

        private static bool ShouldExcludeRelativePath(string relativePath)
        {
            string[] segments = relativePath.Split(new char[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries);
            foreach (string seg in segments)
            {
                foreach (string excluded in ExcludedDirNames)
                {
                    if (string.Equals(seg, excluded, StringComparison.OrdinalIgnoreCase))
                        return true;
                }
            }
            return false;
        }

        private static void WriteEmbeddedUninstaller(string destination)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream stream = asm.GetManifestResourceStream("VideoToolbox.Uninstaller.exe"))
            {
                if (stream == null)
                    throw new InvalidOperationException("安装包缺少内置卸载器资源。");
                using (FileStream fs = new FileStream(destination, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    stream.CopyTo(fs);
                }
            }
        }

        private static string WriteLauncherScript(string installDir, string repoUrl, string gitRef)
        {
            string path = Path.Combine(installDir, "启动视频工具箱.cmd");
            StringBuilder sb = new StringBuilder();
            sb.AppendLine("@echo off");
            sb.AppendLine("chcp 65001 >nul");
            sb.AppendLine("setlocal EnableExtensions");
            sb.AppendLine("cd /d \"%~dp0\"");
            sb.AppendLine("title 视频工具箱 v" + BuildInfo.Version);
            sb.AppendLine("rem 来源: " + repoUrl + " @ " + gitRef + "（仅程序本身，无本地模型）");
            sb.AppendLine("if exist \".tools\\node-portable\\node.exe\" set \"PATH=%CD%\\.tools\\node-portable;%PATH%\"");
            sb.AppendLine("where node >nul 2>nul");
            sb.AppendLine("if errorlevel 1 (");
            sb.AppendLine("  echo [错误] 未检测到 Node.js。请先安装 Node.js 24 LTS 或重新运行在线安装包。");
            sb.AppendLine("  echo        下载: https://nodejs.org/");
            sb.AppendLine("  pause");
            sb.AppendLine("  exit /b 1");
            sb.AppendLine(")");
            sb.AppendLine("if not exist \"node_modules\\electron-vite\" (");
            sb.AppendLine("  echo [首次运行] 正在安装程序依赖...");
            sb.AppendLine("  call npm install --no-audit --no-fund");
            sb.AppendLine("  if errorlevel 1 ( echo [错误] 依赖安装失败。 & pause & exit /b 1 )");
            sb.AppendLine(")");
            sb.AppendLine("if not exist \"apps\\desktop\\out\\main\\index.js\" (");
            sb.AppendLine("  echo [首次运行] 正在构建程序...");
            sb.AppendLine("  call npm run build");
            sb.AppendLine("  if errorlevel 1 ( echo [错误] 程序构建失败。 & pause & exit /b 1 )");
            sb.AppendLine(")");
            sb.AppendLine("if not exist \"node_modules\\electron\\path.txt\" (");
            sb.AppendLine("  if exist \"node_modules\\electron\\install.js\" (");
            sb.AppendLine("    echo [启动] 正在准备 Electron 运行时...");
            sb.AppendLine("    call node \"node_modules\\electron\\install.js\"");
            sb.AppendLine("    if errorlevel 1 ( echo [错误] Electron 运行时准备失败。 & pause & exit /b 1 )");
            sb.AppendLine("  )");
            sb.AppendLine(")");
            sb.AppendLine("call npm run start");
            File.WriteAllText(path, sb.ToString(), new UTF8Encoding(false));
            return path;
        }

        private static void CreateShortcuts(InstallOptions options, InstallReceipt receipt, string launcherPath, string uninstallerPath)
        {
            string iconPath = File.Exists(uninstallerPath) ? uninstallerPath : launcherPath;
            if (options.DesktopShortcut)
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                string link = Path.Combine(desktop, BuildInfo.ProductName + ".lnk");
                Shortcuts.Create(link, launcherPath, string.Empty, options.InstallDir, iconPath, BuildInfo.Description);
                receipt.Shortcuts.Add(link);
            }
            if (options.StartMenuShortcut)
            {
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                string folder = Path.Combine(programs, BuildInfo.ProductName);
                Directory.CreateDirectory(folder);
                string appLink = Path.Combine(folder, BuildInfo.ProductName + ".lnk");
                string uninstallLink = Path.Combine(folder, "卸载" + BuildInfo.ProductName + ".lnk");
                Shortcuts.Create(appLink, launcherPath, string.Empty, options.InstallDir, iconPath, BuildInfo.Description);
                Shortcuts.Create(uninstallLink, uninstallerPath, "/UNINSTALL", options.InstallDir, uninstallerPath, "卸载 " + BuildInfo.ProductName);
                receipt.Shortcuts.Add(appLink);
                receipt.Shortcuts.Add(uninstallLink);
            }
        }

        private static int RunProcessLogged(string fileName, string arguments, string workDir, string prependPath, IInstallProgress progress)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = fileName;
            psi.Arguments = arguments;
            psi.WorkingDirectory = string.IsNullOrEmpty(workDir) ? Environment.CurrentDirectory : workDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            if (!string.IsNullOrEmpty(prependPath))
            {
                string current = psi.EnvironmentVariables["PATH"] ?? string.Empty;
                psi.EnvironmentVariables["PATH"] = prependPath + ";" + current;
            }

            using (Process p = new Process())
            {
                p.StartInfo = psi;
                p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) { SetupLog.Write("  " + e.Data); progress.Log(e.Data); }
                };
                p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (!string.IsNullOrEmpty(e.Data)) { SetupLog.Write("  [err] " + e.Data); progress.Log(e.Data); }
                };
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                while (!p.WaitForExit(200))
                {
                    if (progress.Cancelled) { try { p.Kill(); } catch { } throw new OperationCanceledException("安装已取消。"); }
                }
                p.WaitForExit();
                return p.ExitCode;
            }
        }

        private static string SafeCombine(string root, string relative)
        {
            if (string.IsNullOrEmpty(relative) || Path.IsPathRooted(relative)) return null;
            string fullRoot = Path.GetFullPath(root);
            if (!fullRoot.EndsWith("\\", StringComparison.Ordinal)) fullRoot += "\\";
            string combined = Path.GetFullPath(Path.Combine(fullRoot, relative));
            if (!combined.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase)) return null;
            return combined;
        }

        private static void CleanDirectoryQuiet(string dir)
        {
            try
            {
                if (!Directory.Exists(dir)) return;
                foreach (string file in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
                {
                    try { File.SetAttributes(file, FileAttributes.Normal); File.Delete(file); } catch { }
                }
                Directory.Delete(dir, true);
            }
            catch { }
        }

        private static string QuoteArg(string s)
        {
            if (string.IsNullOrEmpty(s)) return "\"\"";
            if (s.IndexOf(' ') >= 0 || s.IndexOf('"') >= 0) return "\"" + s.Replace("\"", "\\\"") + "\"";
            return s;
        }

        private static InstallResult Cancelled(InstallResult result) { return CancelledWith(result, "安装已取消。"); }

        private static InstallResult CancelledWith(InstallResult result, string reason)
        {
            result.Success = false;
            result.Cancelled = true;
            result.Error = reason;
            SetupLog.Write(reason);
            return result;
        }
    }
}
