// @version 4.22.5

using System;
using System.IO;
using System.Text;

namespace VideoToolbox.Setup
{
    /// <summary>安装日志：%TEMP% 下逐行落盘，失败时供用户回传。</summary>
    internal static class SetupLog
    {
        private static readonly object Gate = new object();
        private static StreamWriter _writer;
        private static string _path;
        private static Action<string> _sink;

        public static string Path
        {
            get { return _path; }
        }

        public static void Init(string requestedPath)
        {
            lock (Gate)
            {
                if (_writer != null) return;
                string path = requestedPath;
                if (string.IsNullOrEmpty(path))
                {
                    path = System.IO.Path.Combine(System.IO.Path.GetTempPath(),
                        "VideoToolboxSetup-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".log");
                }
                try
                {
                    string dir = System.IO.Path.GetDirectoryName(path);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    _writer = new StreamWriter(path, false, new UTF8Encoding(false));
                    _writer.AutoFlush = true;
                    _path = path;
                }
                catch
                {
                    _writer = null;
                    _path = null;
                }
            }
        }

        public static void SetSink(Action<string> sink)
        {
            lock (Gate) { _sink = sink; }
        }

        public static void Write(string message)
        {
            string line = DateTime.Now.ToString("HH:mm:ss.fff") + "  " + message;
            Action<string> sink;
            lock (Gate)
            {
                if (_writer != null)
                {
                    try { _writer.WriteLine(line); }
                    catch { }
                }
                sink = _sink;
            }
            if (sink != null)
            {
                try { sink(line); }
                catch { }
            }
        }

        public static void Write(string format, params object[] args)
        {
            Write(string.Format(format, args));
        }

        public static void Error(string message, Exception ex)
        {
            if (ex == null)
            {
                Write("错误：" + message);
                return;
            }
            Write("错误：" + message + " | " + ex.GetType().Name + ": " + ex.Message);
            if (!string.IsNullOrEmpty(ex.StackTrace)) Write(ex.StackTrace);
        }

        public static void Close()
        {
            lock (Gate)
            {
                if (_writer != null)
                {
                    try { _writer.Flush(); _writer.Dispose(); }
                    catch { }
                    _writer = null;
                }
            }
        }
    }
}
