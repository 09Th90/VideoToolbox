// @version 4.22.5

using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;

namespace VideoToolbox.Setup
{
    internal static class FileOps
    {
        public static string FormatBytes(long bytes)
        {
            if (bytes < 0) return "-";
            double value = bytes;
            string[] units = new string[] { "B", "KB", "MB", "GB", "TB" };
            int unit = 0;
            while (value >= 1024 && unit < units.Length - 1)
            {
                value /= 1024;
                unit++;
            }
            if (unit == 0) return ((long)value).ToString(CultureInfo.InvariantCulture) + " B";
            return value.ToString(value >= 100 ? "0" : "0.0", CultureInfo.InvariantCulture) + " " + units[unit];
        }

        public static string NormalizeDir(string path)
        {
            if (path == null) return string.Empty;
            string value = path.Trim().Trim('"');
            if (value.Length == 0) return string.Empty;
            try
            {
                value = Path.GetFullPath(value);
            }
            catch
            {
                return string.Empty;
            }
            value = value.TrimEnd('\\', '/');
            if (value.Length == 2 && value[1] == ':') value += "\\";
            return value;
        }

        public static bool IsSubPath(string child, string parent)
        {
            if (string.IsNullOrEmpty(child) || string.IsNullOrEmpty(parent)) return false;
            string c = NormalizeDir(child);
            string p = NormalizeDir(parent);
            if (c.Length == 0 || p.Length == 0) return false;
            string prefix = p.EndsWith("\\", StringComparison.Ordinal) ? p : p + "\\";
            return c.StartsWith(prefix, StringComparison.OrdinalIgnoreCase);
        }

        public static bool PathEquals(string a, string b)
        {
            return string.Equals(NormalizeDir(a), NormalizeDir(b), StringComparison.OrdinalIgnoreCase);
        }

        public static string NearestExistingParent(string dir)
        {
            string current = NormalizeDir(dir);
            while (!string.IsNullOrEmpty(current))
            {
                if (Directory.Exists(current)) return current;
                DirectoryInfo parent = Directory.GetParent(current);
                if (parent == null) return null;
                current = parent.FullName;
            }
            return null;
        }

        /// <summary>不实际创建安装目录，只在最近的存在父目录做一次写测试。</summary>
        public static bool CanWriteDirectory(string dir)
        {
            string parent = NearestExistingParent(dir);
            if (parent == null) return false;
            string probe = Path.Combine(parent, ".vt-write-probe-" + Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                using (FileStream fs = new FileStream(probe, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    fs.WriteByte(0);
                }
                File.Delete(probe);
                return true;
            }
            catch
            {
                try { if (File.Exists(probe)) File.Delete(probe); }
                catch { }
                return false;
            }
        }

        public static bool IsProtectedDirectory(string dir)
        {
            string d = NormalizeDir(dir);
            if (d.Length == 0) return false;
            string windows = NormalizeDir(Environment.GetFolderPath(Environment.SpecialFolder.Windows));
            string pf = NormalizeDir(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles));
            string pf86 = NormalizeDir(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86));
            return PathEquals(d, windows) || IsSubPath(d, windows)
                || PathEquals(d, pf) || IsSubPath(d, pf)
                || (pf86.Length > 0 && (PathEquals(d, pf86) || IsSubPath(d, pf86)));
        }

        public static bool IsRootDirectory(string dir)
        {
            string d = NormalizeDir(dir);
            if (d.Length == 0) return true;
            string root = Path.GetPathRoot(d);
            return string.Equals(d.TrimEnd('\\'), (root ?? string.Empty).TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
        }

        public static long GetFreeBytes(string dir)
        {
            try
            {
                string root = Path.GetPathRoot(NormalizeDir(dir));
                if (string.IsNullOrEmpty(root)) return -1;
                DriveInfo drive = new DriveInfo(root);
                if (!drive.IsReady) return -1;
                return drive.AvailableFreeSpace;
            }
            catch
            {
                return -1;
            }
        }

        public static bool IsJunction(string path)
        {
            try
            {
                if (!Directory.Exists(path)) return false;
                FileAttributes attrs = File.GetAttributes(path);
                return (attrs & FileAttributes.ReparsePoint) != 0;
            }
            catch
            {
                return false;
            }
        }

        public static bool CreateJunction(string linkPath, string targetPath)
        {
            try
            {
                string parent = Path.GetDirectoryName(linkPath);
                if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "cmd.exe");
                psi.Arguments = "/d /c mklink /J " + Quote(linkPath) + " " + Quote(targetPath);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                using (Process p = Process.Start(psi))
                {
                    string output = p.StandardOutput.ReadToEnd() + p.StandardError.ReadToEnd();
                    p.WaitForExit(15000);
                    SetupLog.Write("mklink 输出：" + output.Trim());
                    return p.HasExited && p.ExitCode == 0 && IsJunction(linkPath);
                }
            }
            catch (Exception ex)
            {
                SetupLog.Error("创建目录联接失败", ex);
                return false;
            }
        }

        public static void RemoveJunction(string path)
        {
            try
            {
                if (!Directory.Exists(path)) return;
                if (!IsJunction(path)) return;
                // 对目录联接执行 Delete 只移除链接本身，不会递归删除目标内容。
                Directory.Delete(path, false);
                SetupLog.Write("已移除目录联接：" + path);
            }
            catch (Exception ex)
            {
                SetupLog.Error("移除目录联接失败：" + path, ex);
            }
        }

        public static long GetDirectorySize(string dir)
        {
            if (!Directory.Exists(dir)) return 0;
            long total = 0;
            try
            {
                foreach (string file in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
                {
                    try { total += new FileInfo(file).Length; }
                    catch { }
                }
            }
            catch
            {
            }
            return total;
        }

        public static string Quote(string value)
        {
            return "\"" + value + "\"";
        }

        public static Process RunHidden(string fileName, string arguments)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = fileName;
            psi.Arguments = arguments;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            return Process.Start(psi);
        }

        public static string RelativeTo(string fullPath, string root)
        {
            string full = Path.GetFullPath(fullPath);
            string baseDir = NormalizeDir(root);
            if (!baseDir.EndsWith("\\", StringComparison.Ordinal)) baseDir += "\\";
            if (full.StartsWith(baseDir, StringComparison.OrdinalIgnoreCase))
                return full.Substring(baseDir.Length);
            return full;
        }

        /// <summary>
        /// 长路径前缀：.NET Framework 的 IO 默认受 260 字符限制，而 Python 运行时的
        /// site-packages 里有更深的目录，解包/删除必须走 \\?\ 形式。
        /// </summary>
        public static string LongPath(string path)
        {
            if (string.IsNullOrEmpty(path)) return path;
            if (path.StartsWith(@"\\?\", StringComparison.Ordinal)) return path;
            string full = Path.GetFullPath(path);
            if (full.StartsWith(@"\\", StringComparison.Ordinal))
                return @"\\?\UNC\" + full.Substring(2);
            return @"\\?\" + full;
        }

        public static void DeleteFileQuiet(string path)
        {
            try
            {
                string longPath = LongPath(path);
                if (File.Exists(longPath))
                {
                    File.SetAttributes(longPath, FileAttributes.Normal);
                    File.Delete(longPath);
                }
            }
            catch (Exception ex)
            {
                SetupLog.Error("删除文件失败：" + path, ex);
            }
        }

        public static void DeleteEmptyDirectories(string root)
        {
            string longRoot = LongPath(root);
            if (!Directory.Exists(longRoot)) return;
            try
            {
                string[] dirs = Directory.GetDirectories(longRoot, "*", SearchOption.AllDirectories);
                Array.Sort(dirs, delegate(string a, string b)
                {
                    return b.Length.CompareTo(a.Length);
                });
                foreach (string dir in dirs)
                {
                    try
                    {
                        if (Directory.GetFileSystemEntries(dir).Length == 0)
                            Directory.Delete(dir, false);
                    }
                    catch { }
                }
            }
            catch { }
        }

        public static string ReadAllTextSafe(string path)
        {
            try
            {
                return File.Exists(path) ? File.ReadAllText(path, Encoding.UTF8) : null;
            }
            catch
            {
                return null;
            }
        }
    }
}
