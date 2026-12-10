// @version 4.22.5

using System;
using System.Collections.Generic;
using System.Text;

namespace VideoToolbox.Setup
{
    /// <summary>自研命令行解析：支持 /S、/DIR="..."、--dir=... 等写法。</summary>
    internal sealed class CommandLine
    {
        private readonly Dictionary<string, string> _values =
            new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly List<string> _order = new List<string>();

        public static CommandLine Parse(string[] args)
        {
            CommandLine cli = new CommandLine();
            if (args == null) return cli;

            foreach (string raw in args)
            {
                if (string.IsNullOrEmpty(raw)) continue;
                string arg = raw.Trim();
                if (arg.StartsWith("/", StringComparison.Ordinal) ||
                    arg.StartsWith("-", StringComparison.Ordinal))
                {
                    int start = arg.StartsWith("--", StringComparison.Ordinal) ? 2 : 1;
                    arg = arg.Substring(start);
                }
                int eq = arg.IndexOf('=');
                string key;
                string value;
                if (eq >= 0)
                {
                    key = arg.Substring(0, eq).Trim();
                    value = arg.Substring(eq + 1).Trim();
                    if (value.Length >= 2 && value[0] == '"' && value[value.Length - 1] == '"')
                        value = value.Substring(1, value.Length - 2);
                }
                else
                {
                    key = arg.Trim();
                    value = "1";
                }
                if (key.Length == 0) continue;
                cli._values[key] = value;
                cli._order.Add(key);
            }
            return cli;
        }

        public bool Has(string key)
        {
            return _values.ContainsKey(key);
        }

        public string Get(string key, string fallback)
        {
            string value;
            return _values.TryGetValue(key, out value) ? value : fallback;
        }

        public string Get(string key)
        {
            return Get(key, string.Empty);
        }

        /// <summary>剔除指定参数后重建命令行，用于 UAC 提权重启。</summary>
        public string RebuildExcept(params string[] exclude)
        {
            HashSet<string> skip = new HashSet<string>(exclude, StringComparer.OrdinalIgnoreCase);
            StringBuilder sb = new StringBuilder();
            foreach (string key in _order)
            {
                if (skip.Contains(key)) continue;
                string value = _values[key];
                if (sb.Length > 0) sb.Append(' ');
                sb.Append('/').Append(key);
                if (value.Length > 0 && value != "1")
                    sb.Append("=\"").Append(value.Replace("\"", string.Empty)).Append('"');
            }
            return sb.ToString();
        }
    }
}
