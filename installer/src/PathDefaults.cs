// @version 4.22.5

using System;
using System.IO;

namespace VideoToolbox.Setup
{
    /// <summary>默认安装位置：优先沿用已安装位置，其次 D 盘，最后当前用户程序目录。</summary>
    internal static class PathDefaults
    {
        public static string DefaultInstallDir()
        {
            InstalledInfo installed = RegistryOps.ReadInstalled();
            if (installed.Exists && !string.IsNullOrEmpty(installed.InstallLocation))
            {
                string existing = FileOps.NormalizeDir(installed.InstallLocation);
                if (existing.Length > 0 && Directory.Exists(existing)) return existing;
            }

            string dRoot = @"D:\";
            if (Directory.Exists(dRoot))
            {
                string candidate = dRoot + BuildInfo.InstallDirName;
                if (FileOps.CanWriteDirectory(candidate)) return candidate;
            }

            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs", "VideoToolbox");
        }

        public static string ResolveSilentDir(CommandLine cli)
        {
            string dir = cli.Get("DIR", string.Empty);
            if (!string.IsNullOrEmpty(dir)) return FileOps.NormalizeDir(dir);
            return DefaultInstallDir();
        }
    }
}
