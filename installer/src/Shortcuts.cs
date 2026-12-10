// @version 4.22.5

using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace VideoToolbox.Setup
{
    /// <summary>
    /// .lnk 快捷方式：直接走 Windows Shell 的 IShellLink / IPersistFile，
    /// 不依赖 WScript.Shell，也不引入第三方库。
    /// </summary>
    internal static class Shortcuts
    {
        public static string DesktopDirectory
        {
            get { return Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory); }
        }

        public static string ProgramsDirectory
        {
            get { return Environment.GetFolderPath(Environment.SpecialFolder.Programs); }
        }

        public static string StartMenuFolder
        {
            get { return Path.Combine(ProgramsDirectory, BuildInfo.ProductName); }
        }

        public static bool Create(string linkPath, string targetPath, string arguments,
            string workingDirectory, string iconPath, string description)
        {
            object shellLink = null;
            try
            {
                string dir = Path.GetDirectoryName(linkPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

                shellLink = new ShellLink();
                IShellLinkW link = (IShellLinkW)shellLink;
                link.SetPath(targetPath);
                if (!string.IsNullOrEmpty(arguments)) link.SetArguments(arguments);
                if (!string.IsNullOrEmpty(workingDirectory)) link.SetWorkingDirectory(workingDirectory);
                if (!string.IsNullOrEmpty(description)) link.SetDescription(description);
                link.SetIconLocation(string.IsNullOrEmpty(iconPath) ? targetPath : iconPath, 0);
                link.SetShowCmd(1); // SW_SHOWNORMAL

                IPersistFile persist = (IPersistFile)shellLink;
                persist.Save(linkPath, true);
                SetupLog.Write("已创建快捷方式：" + linkPath);
                return File.Exists(linkPath);
            }
            catch (Exception ex)
            {
                SetupLog.Error("创建快捷方式失败：" + linkPath, ex);
                return false;
            }
            finally
            {
                if (shellLink != null)
                {
                    try { Marshal.FinalReleaseComObject(shellLink); }
                    catch { }
                }
            }
        }

        public static void Delete(string path)
        {
            try
            {
                if (File.Exists(path))
                {
                    File.Delete(path);
                    SetupLog.Write("已删除快捷方式：" + path);
                }
            }
            catch (Exception ex)
            {
                SetupLog.Error("删除快捷方式失败：" + path, ex);
            }
        }

        [ComImport]
        [Guid("00021401-0000-0000-C000-000000000046")]
        private class ShellLink
        {
        }

        [ComImport]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        [Guid("000214F9-0000-0000-C000-000000000046")]
        private interface IShellLinkW
        {
            void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cch,
                IntPtr pfd, int fFlags);
            void GetIDList(out IntPtr ppidl);
            void SetIDList(IntPtr pidl);
            void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cch);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
            void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cch);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cch);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
            void GetHotkey(out short pwHotkey);
            void SetHotkey(short wHotkey);
            void GetShowCmd(out int piShowCmd);
            void SetShowCmd(int iShowCmd);
            void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath,
                int cch, out int piIcon);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, int dwReserved);
            void Resolve(IntPtr hwnd, int fFlags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
        }

        [ComImport]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        [Guid("0000010B-0000-0000-C000-000000000046")]
        private interface IPersistFile
        {
            void GetClassID(out Guid pClassID);
            [PreserveSig]
            int IsDirty();
            void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, int dwMode);
            void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName,
                [MarshalAs(UnmanagedType.Bool)] bool fRemember);
            void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
            void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
        }
    }
}
