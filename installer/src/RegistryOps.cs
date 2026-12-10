// @version 4.22.5

using System;
using System.Globalization;
using System.IO;
using Microsoft.Win32;

namespace VideoToolbox.Setup
{
    internal sealed class InstalledInfo
    {
        public bool Exists;
        public string DisplayName = string.Empty;
        public string Version = string.Empty;
        public string InstallLocation = string.Empty;
        public string UninstallString = string.Empty;
    }

    /// <summary>仅写 HKCU，不需要管理员权限；卸载信息进入 Windows「应用和功能」。</summary>
    internal static class RegistryOps
    {
        public const string AppRegistryKey = @"Software\VideoToolbox\VideoToolbox";
        public const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + BuildInfo.AppId;

        public static InstalledInfo ReadInstalled()
        {
            InstalledInfo info = new InstalledInfo();
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(UninstallKey))
                {
                    if (key == null) return info;
                    info.Exists = true;
                    info.DisplayName = Convert.ToString(key.GetValue("DisplayName", string.Empty));
                    info.Version = Convert.ToString(key.GetValue("DisplayVersion", string.Empty));
                    info.InstallLocation = Convert.ToString(key.GetValue("InstallLocation", string.Empty));
                    info.UninstallString = Convert.ToString(key.GetValue("UninstallString", string.Empty));
                }
            }
            catch (Exception ex)
            {
                SetupLog.Error("读取已安装信息失败", ex);
            }
            return info;
        }

        public static void WriteUninstallEntry(InstallReceipt receipt, long estimatedBytes)
        {
            string exePath = Path.Combine(receipt.InstallDir, BuildInfo.ExeName);
            string uninstaller = Path.Combine(receipt.InstallDir, BuildInfo.UninstallerName);

            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
            {
                key.SetValue("DisplayName", BuildInfo.DisplayName, RegistryValueKind.String);
                key.SetValue("DisplayVersion", BuildInfo.Version, RegistryValueKind.String);
                key.SetValue("Publisher", BuildInfo.Publisher, RegistryValueKind.String);
                key.SetValue("DisplayIcon", FileOps.Quote(exePath) + ",0", RegistryValueKind.String);
                key.SetValue("InstallLocation", receipt.InstallDir, RegistryValueKind.String);
                key.SetValue("UninstallString", FileOps.Quote(uninstaller) + " /uninstall", RegistryValueKind.String);
                key.SetValue("QuietUninstallString", FileOps.Quote(uninstaller) + " /S /uninstall", RegistryValueKind.String);
                key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd", CultureInfo.InvariantCulture), RegistryValueKind.String);
                key.SetValue("EstimatedSize", (int)Math.Max(1, estimatedBytes / 1024), RegistryValueKind.DWord);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                key.SetValue("Comments", BuildInfo.Description, RegistryValueKind.String);
            }

            using (RegistryKey appKey = Registry.CurrentUser.CreateSubKey(AppRegistryKey))
            {
                appKey.SetValue("InstallDir", receipt.InstallDir, RegistryValueKind.String);
                appKey.SetValue("Version", BuildInfo.Version, RegistryValueKind.String);
                appKey.SetValue("EngineRoot", receipt.EngineRoot ?? string.Empty, RegistryValueKind.String);
                appKey.SetValue("Receipt", receipt.ReceiptPath, RegistryValueKind.String);
            }
            SetupLog.Write("已写入卸载注册表：" + UninstallKey);
        }

        public static void RemoveUninstallEntry()
        {
            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);
                Registry.CurrentUser.DeleteSubKeyTree(AppRegistryKey, false);
                SetupLog.Write("已移除卸载注册表项。");
            }
            catch (Exception ex)
            {
                SetupLog.Error("移除卸载注册表失败", ex);
            }
        }
    }
}
