
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace VideoToolbox.Setup
{
    /// <summary>安装回执：记录本次安装写下的文件、快捷方式、引擎链接，供卸载精确清理。</summary>
    internal sealed class InstallReceipt
    {
        public string AppId = BuildInfo.AppId;
        public string Product = BuildInfo.ProductName;
        public string Version = BuildInfo.Version;
        public string InstallDir = string.Empty;
        public string InstalledAt = string.Empty;
        public string EngineRoot = string.Empty;
        public bool EngineLinked;
        /// <summary>校准内核运行时（.runtime）部署状态：installed / skipped / failed: ...；空=旧版回执无此步骤。</summary>
        public string RuntimeState = string.Empty;
        public readonly List<string> Files = new List<string>();
        public readonly List<string> Shortcuts = new List<string>();

        public string ReceiptPath
        {
            get { return Path.Combine(InstallDir, "installer-receipt.txt"); }
        }

        public void Save()
        {
            StringBuilder sb = new StringBuilder();
            sb.AppendLine("VTBOX-RECEIPT 1");
            sb.AppendLine("appId=" + AppId);
            sb.AppendLine("product=" + Product);
            sb.AppendLine("version=" + Version);
            sb.AppendLine("installDir=" + InstallDir);
            sb.AppendLine("installedAt=" + InstalledAt);
            sb.AppendLine("engineRoot=" + EngineRoot);
            sb.AppendLine("engineLinked=" + (EngineLinked ? "1" : "0"));
            if (!string.IsNullOrEmpty(RuntimeState)) sb.AppendLine("runtimeState=" + RuntimeState);
            sb.AppendLine("[files]");
            foreach (string file in Files) sb.AppendLine(file);
            sb.AppendLine("[shortcuts]");
            foreach (string shortcut in Shortcuts) sb.AppendLine(shortcut);
            File.WriteAllText(ReceiptPath, sb.ToString(), new UTF8Encoding(false));
            SetupLog.Write("已写入安装回执：" + ReceiptPath);
        }

        public static InstallReceipt Load(string installDir)
        {
            string path = Path.Combine(installDir, "installer-receipt.txt");
            if (!File.Exists(path)) return null;
            try
            {
                string[] lines = File.ReadAllLines(path, Encoding.UTF8);
                if (lines.Length == 0 || !lines[0].StartsWith("VTBOX-RECEIPT", StringComparison.Ordinal))
                    return null;

                InstallReceipt receipt = new InstallReceipt();
                string section = "meta";
                for (int i = 1; i < lines.Length; i++)
                {
                    string line = lines[i];
                    if (line.Length == 0) continue;
                    if (line == "[files]") { section = "files"; continue; }
                    if (line == "[shortcuts]") { section = "shortcuts"; continue; }
                    if (section == "files") { receipt.Files.Add(line); continue; }
                    if (section == "shortcuts") { receipt.Shortcuts.Add(line); continue; }

                    int eq = line.IndexOf('=');
                    if (eq <= 0) continue;
                    string key = line.Substring(0, eq);
                    string value = line.Substring(eq + 1);
                    if (key == "appId") receipt.AppId = value;
                    else if (key == "product") receipt.Product = value;
                    else if (key == "version") receipt.Version = value;
                    else if (key == "installDir") receipt.InstallDir = value;
                    else if (key == "installedAt") receipt.InstalledAt = value;
                    else if (key == "engineRoot") receipt.EngineRoot = value;
                    else if (key == "engineLinked") receipt.EngineLinked = value == "1";
                    else if (key == "runtimeState") receipt.RuntimeState = value;
                }
                if (string.IsNullOrEmpty(receipt.InstallDir)) receipt.InstallDir = installDir;
                return receipt;
            }
            catch (Exception ex)
            {
                SetupLog.Error("读取安装回执失败", ex);
                return null;
            }
        }
    }
}
