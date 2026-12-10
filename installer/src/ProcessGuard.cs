// @version 4.22.5

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using System.Windows.Forms;

namespace VideoToolbox.Setup
{
    /// <summary>安装前关闭正在运行的主程序及其子进程（ffmpeg / Python 引擎等）。</summary>
    internal static class ProcessGuard
    {
        public static bool IsElevated
        {
            get
            {
                try
                {
                    WindowsIdentity identity = WindowsIdentity.GetCurrent();
                    WindowsPrincipal principal = new WindowsPrincipal(identity);
                    return principal.IsInRole(WindowsBuiltInRole.Administrator);
                }
                catch
                {
                    return false;
                }
            }
        }

        public static List<Process> FindRunning(string installDir)
        {
            List<Process> result = new List<Process>();
            int self = Process.GetCurrentProcess().Id;
            Process[] all;
            try { all = Process.GetProcesses(); }
            catch { return result; }

            foreach (Process process in all)
            {
                if (process.Id == self) continue;
                try
                {
                    string file = process.MainModule != null ? process.MainModule.FileName : null;
                    if (string.IsNullOrEmpty(file)) continue;
                    if (FileOps.IsSubPath(file, installDir))
                        result.Add(process);
                    else
                        process.Dispose();
                }
                catch
                {
                    try { process.Dispose(); }
                    catch { }
                }
            }
            return result;
        }

        /// <summary>先礼后兵：CloseMainWindow → 等待 4 秒 → taskkill /T /F。</summary>
        public static bool CloseRunning(string installDir, Action<string> log)
        {
            List<Process> running = FindRunning(installDir);
            if (running.Count == 0) return true;

            foreach (Process process in running)
            {
                try
                {
                    if (log != null) log("请求关闭：" + process.ProcessName + " (" + process.Id + ")");
                    if (process.MainWindowHandle != IntPtr.Zero) process.CloseMainWindow();
                }
                catch { }
            }

            DateTime deadline = DateTime.Now.AddSeconds(4);
            while (DateTime.Now < deadline)
            {
                bool any = false;
                foreach (Process process in running)
                {
                    try { if (!process.HasExited) { any = true; break; } }
                    catch { }
                }
                if (!any) break;
                System.Threading.Thread.Sleep(150);
            }

            foreach (Process process in running)
            {
                try
                {
                    if (process.HasExited) continue;
                    if (log != null) log("强制结束进程树：" + process.ProcessName + " (" + process.Id + ")");
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "taskkill.exe");
                    psi.Arguments = "/PID " + process.Id + " /T /F";
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    using (Process killer = Process.Start(psi))
                    {
                        killer.WaitForExit(8000);
                    }
                }
                catch (Exception ex)
                {
                    SetupLog.Error("结束进程失败", ex);
                }
            }

            System.Threading.Thread.Sleep(400);
            List<Process> remaining = FindRunning(installDir);
            foreach (Process p in remaining) { try { p.Dispose(); } catch { } }
            return remaining.Count == 0;
        }

        public static bool RestartElevated(string arguments)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = Application.ExecutablePath;
                psi.Arguments = arguments;
                psi.UseShellExecute = true;
                psi.Verb = "runas";
                psi.WorkingDirectory = Path.GetDirectoryName(Application.ExecutablePath);
                Process.Start(psi);
                return true;
            }
            catch (Exception ex)
            {
                SetupLog.Error("请求管理员权限失败", ex);
                return false;
            }
        }
    }
}
