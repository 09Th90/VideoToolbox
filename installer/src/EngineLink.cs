// @version 4.22.5

using System;
using System.Collections.Generic;
using System.IO;
using Microsoft.Win32;

namespace VideoToolbox.Setup
{
    internal sealed class EngineCandidate
    {
        public string Path;
        public string Source;
    }

    /// <summary>
    /// 关联本机已有的「视频工具箱」Python 引擎。
    /// 只建立 &lt;安装目录&gt;\resources\python 目录联接，不复制引擎、不改系统环境变量；
    /// 主进程的 discoverPythonRoot 会把它当作打包候选直接发现。
    /// </summary>
    internal static class EngineLink
    {
        public static string LinkPath(string installDir)
        {
            return Path.Combine(installDir, "resources", "python");
        }

        public static bool IsEngineRoot(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            try
            {
                string root = FileOps.NormalizeDir(path);
                if (root.Length == 0 || !Directory.Exists(root)) return false;
                return File.Exists(Path.Combine(root, "src", "agent_cli.py"));
            }
            catch
            {
                return false;
            }
        }

        public static List<EngineCandidate> Detect(string installerDir)
        {
            List<EngineCandidate> list = new List<EngineCandidate>();
            HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            AddCandidate(list, seen, @"D:\VideoToolbox", "本机已安装");
            AddCandidate(list, seen, @"D:\视频工具箱", "本机已安装");
            AddCandidate(list, seen, Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs", "视频工具箱"), "用户目录");
            AddCandidate(list, seen, Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                "视频工具箱"), "Program Files");
            AddCandidate(list, seen, Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                "VideoToolbox"), "用户目录");

            // 开发布局：安装器位于 dist\installer 时，向上两级可回到工程父目录。
            try
            {
                string up1 = Path.GetFullPath(Path.Combine(installerDir, ".."));
                string up2 = Path.GetFullPath(Path.Combine(up1, ".."));
                AddCandidate(list, seen, Path.Combine(up1, "视频工具箱"), "相邻工程");
                AddCandidate(list, seen, Path.Combine(up2, "视频工具箱"), "相邻工程");
                AddCandidate(list, seen, Path.Combine(up2, "..", "视频工具箱"), "相邻工程");
            }
            catch { }

            // 从卸载注册表反查：兼容安装位置不固定的原 Python 版。
            try
            {
                string[] roots = new string[]
                {
                    @"Software\Microsoft\Windows\CurrentVersion\Uninstall",
                    @"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"
                };
                foreach (string root in roots)
                {
                    using (RegistryKey key = Registry.LocalMachine.OpenSubKey(root))
                    {
                        if (key == null) continue;
                        foreach (string name in key.GetSubKeyNames())
                        {
                            using (RegistryKey sub = key.OpenSubKey(name))
                            {
                                if (sub == null) continue;
                                string display = Convert.ToString(sub.GetValue("DisplayName", string.Empty));
                                if (display.IndexOf("视频工具箱", StringComparison.Ordinal) < 0 &&
                                    display.IndexOf("VideoToolbox", StringComparison.OrdinalIgnoreCase) < 0) continue;
                                string location = Convert.ToString(sub.GetValue("InstallLocation", string.Empty));
                                if (!string.IsNullOrEmpty(location))
                                    AddCandidate(list, seen, location, "注册表");
                            }
                        }
                    }
                }
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(
                    @"Software\Microsoft\Windows\CurrentVersion\Uninstall"))
                {
                    if (key != null)
                    {
                        foreach (string name in key.GetSubKeyNames())
                        {
                            using (RegistryKey sub = key.OpenSubKey(name))
                            {
                                if (sub == null) continue;
                                string display = Convert.ToString(sub.GetValue("DisplayName", string.Empty));
                                if (display.IndexOf("视频工具箱", StringComparison.Ordinal) < 0 &&
                                    display.IndexOf("VideoToolbox", StringComparison.OrdinalIgnoreCase) < 0) continue;
                                string location = Convert.ToString(sub.GetValue("InstallLocation", string.Empty));
                                if (!string.IsNullOrEmpty(location))
                                    AddCandidate(list, seen, location, "注册表");
                            }
                        }
                    }
                }
            }
            catch { }

            return list;
        }

        private static void AddCandidate(List<EngineCandidate> list, HashSet<string> seen, string path, string source)
        {
            if (!IsEngineRoot(path)) return;
            string full = FileOps.NormalizeDir(path);
            if (seen.Contains(full)) return;
            seen.Add(full);
            EngineCandidate candidate = new EngineCandidate();
            candidate.Path = full;
            candidate.Source = source;
            list.Add(candidate);
        }

        /// <summary>建立/更新目录联接；返回空字符串表示成功，否则为错误原因。</summary>
        public static string Link(string installDir, string engineRoot)
        {
            string link = LinkPath(installDir);
            string target = FileOps.NormalizeDir(engineRoot);

            if (!IsEngineRoot(target))
                return "引擎目录无效：未找到 src\\agent_cli.py。";

            if (FileOps.IsSubPath(target, installDir) || FileOps.PathEquals(target, installDir))
                return "不能把程序目录自身或其子目录作为引擎目录。";

            if (Directory.Exists(link))
            {
                if (FileOps.IsJunction(link))
                {
                    FileOps.RemoveJunction(link);
                }
                else
                {
                    return "安装目录下已存在 resources\\python 实体目录，安装程序不会改动它。";
                }
            }

            if (!FileOps.CreateJunction(link, target))
                return "建立目录联接失败，请检查引擎目录权限。";

            return string.Empty;
        }

        public static void Unlink(string installDir)
        {
            string link = LinkPath(installDir);
            if (FileOps.IsJunction(link))
                FileOps.RemoveJunction(link);
        }
    }
}
