// @version 4.22.5

using System;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;

namespace VideoToolbox.Build
{
    /// <summary>
    /// 自研载荷封装器：把 ZIP 追加到安装器 exe 尾部，并写入 64 字节索引。
    /// 与运行时 VideoToolbox.Setup.Payload 的格式严格一致。
    /// 用法：
    ///   PayloadBuilder append <installer.exe> <payload.zip> <output.exe>
    ///   PayloadBuilder info <installer.exe>
    ///   PayloadBuilder verify <installer.exe>
    /// </summary>
    internal static class PayloadBuilder
    {
        private const int FooterSize = 64;
        private static readonly byte[] Magic = new byte[]
        {
            (byte)'V', (byte)'T', (byte)'B', (byte)'O', (byte)'X',
            (byte)'P', (byte)'A', (byte)'Y', (byte)'L', (byte)'O', (byte)'A', (byte)'D',
            (byte)'1', 0, 0, 0
        };

        private static int Main(string[] args)
        {
            // .NET Framework 默认走 legacy 路径校验（260 上限）；Python 运行时有更深目录，
            // 必须在任何 IO 之前关掉，\\?\ 前缀才会被接受。
            AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
            AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
            try
            {
                if (args.Length >= 4 && args[0] == "append")
                {
                    Append(args[1], args[2], args[3]);
                    return 0;
                }
                if (args.Length >= 2 && args[0] == "info")
                {
                    Info(args[1], true);
                    return 0;
                }
                if (args.Length >= 2 && args[0] == "verify")
                {
                    Info(args[1], false);
                    return 0;
                }
                if (args.Length >= 3 && args[0] == "makezip")
                {
                    MakeZip(args[1], args[2]);
                    return 0;
                }
                Console.Error.WriteLine("用法：PayloadBuilder append <exe> <zip> <out> | info <exe> | verify <exe> | makezip <dir> <zip>");
                return 1;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("失败：" + ex.Message);
                if (Environment.GetEnvironmentVariable("VT_PAYLOAD_DEBUG") == "1")
                    Console.Error.WriteLine(ex.ToString());
                return 1;
            }
        }

        private static void Append(string exePath, string zipPath, string outputPath)
        {
            long exeLength = new FileInfo(exePath).Length;
            long length = new FileInfo(zipPath).Length;

            string dir = Path.GetDirectoryName(Path.GetFullPath(outputPath));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            byte[] sha;
            // 流式复制：载荷可达数 GB，禁止 ReadAllBytes 把 exe + zip 同时读进内存。
            using (SHA256 hasher = SHA256.Create())
            using (FileStream output = new FileStream(outputPath, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20))
            {
                using (FileStream exe = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20))
                {
                    exe.CopyTo(output, 1 << 20);
                }

                byte[] buffer = new byte[1 << 20];
                using (FileStream zip = new FileStream(zipPath, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20))
                {
                    int read;
                    while ((read = zip.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        hasher.TransformBlock(buffer, 0, read, null, 0);
                        output.Write(buffer, 0, read);
                    }
                }
                hasher.TransformFinalBlock(new byte[0], 0, 0);
                sha = hasher.Hash;

                byte[] footer = new byte[FooterSize];
                Array.Copy(Magic, 0, footer, 0, Magic.Length);
                Array.Copy(BitConverter.GetBytes(exeLength), 0, footer, 16, 8);
                Array.Copy(BitConverter.GetBytes(length), 0, footer, 24, 8);
                Array.Copy(sha, 0, footer, 32, 32);
                output.Write(footer, 0, footer.Length);
            }

            Console.WriteLine("offset=" + exeLength);
            Console.WriteLine("length=" + length);
            Console.WriteLine("sha256=" + ToHex(sha));
            Console.WriteLine("output=" + Path.GetFullPath(outputPath));
        }

        private static void Info(string exePath, bool verbose)
        {
            using (FileStream fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (fs.Length < FooterSize) throw new InvalidDataException("文件太短，没有载荷索引。");
                fs.Seek(-FooterSize, SeekOrigin.End);
                byte[] footer = new byte[FooterSize];
                ReadExact(fs, footer, 0, footer.Length);
                for (int i = 0; i < Magic.Length; i++)
                    if (footer[i] != Magic[i]) throw new InvalidDataException("载荷魔数不匹配。");

                long offset = BitConverter.ToInt64(footer, 16);
                long length = BitConverter.ToInt64(footer, 24);
                byte[] expected = new byte[32];
                Array.Copy(footer, 32, expected, 0, 32);

                Console.WriteLine("offset=" + offset);
                Console.WriteLine("length=" + length);
                Console.WriteLine("sha256=" + ToHex(expected));

                if (verbose)
                {
                    using (SubStream sub = new SubStream(fs, offset, length))
                    using (ZipArchive archive = new ZipArchive(sub, ZipArchiveMode.Read, true))
                    {
                        long total = 0;
                        int count = 0;
                        foreach (ZipArchiveEntry entry in archive.Entries)
                        {
                            if (entry.FullName.EndsWith("/", StringComparison.Ordinal)) continue;
                            count++;
                            total += entry.Length;
                        }
                        Console.WriteLine("files=" + count);
                        Console.WriteLine("uncompressed=" + total);
                    }
                }

                // 校验
                fs.Seek(offset, SeekOrigin.Begin);
                using (SHA256 hasher = SHA256.Create())
                {
                    byte[] buffer = new byte[1024 * 1024];
                    long remaining = length;
                    while (remaining > 0)
                    {
                        int read = fs.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
                        if (read <= 0) throw new EndOfStreamException();
                        hasher.TransformBlock(buffer, 0, read, null, 0);
                        remaining -= read;
                    }
                    hasher.TransformFinalBlock(new byte[0], 0, 0);
                    bool ok = true;
                    for (int i = 0; i < 32; i++) if (hasher.Hash[i] != expected[i]) { ok = false; break; }
                    Console.WriteLine("verified=" + (ok ? "true" : "false"));
                    if (!ok) throw new InvalidDataException("SHA-256 校验失败。");
                }
            }
        }

        private static void MakeZip(string dir, string zipPath)
        {
            if (File.Exists(zipPath)) File.Delete(zipPath);
            string rootFull = Path.GetFullPath(dir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;
            // Python 运行时里有超过 260 字符的深层路径：枚举与打开都必须走 \\?\ 长路径前缀。
            string scanRoot = @"\\?\" + rootFull;
            long total = 0;
            int count = 0;
            // 逐条目写入 + NoCompression：绝大部分是已压缩的 DLL/EXE，再压缩收益低而耗时长；
            // 同时避免 ZipFile.CreateFromDirectory 一次性把目录枚举成数组。
            using (FileStream fs = new FileStream(zipPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1 << 20))
            using (ZipArchive archive = new ZipArchive(fs, ZipArchiveMode.Create, true))
            {
                foreach (string file in Directory.EnumerateFiles(scanRoot, "*", SearchOption.AllDirectories))
                {
                    // 目标 zip 若正好落在被打包目录里，跳过它自身，否则一边写一边被枚举。
                    if (string.Equals(file, @"\\?\" + Path.GetFullPath(zipPath), StringComparison.OrdinalIgnoreCase)) continue;
                    string name = file.Substring(scanRoot.Length).Replace('\\', '/');
                    ZipArchiveEntry entry = archive.CreateEntry(name, CompressionLevel.NoCompression);
                    entry.LastWriteTime = File.GetLastWriteTime(file);
                    using (Stream target = entry.Open())
                    using (FileStream source = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20))
                    {
                        source.CopyTo(target, 1 << 20);
                    }
                    total += new FileInfo(file).Length;
                    count++;
                }
            }
            if (total > 3800L * 1024 * 1024)
            {
                throw new InvalidDataException(
                    "载荷解压后约 " + (total / (1024.0 * 1024 * 1024)).ToString("F2") +
                    " GB，超过 .NET Framework ZipArchive 的 4 GB 写入上限，需要改为分卷载荷。");
            }
            Console.WriteLine("zip=" + Path.GetFullPath(zipPath));
            Console.WriteLine("files=" + count);
            Console.WriteLine("uncompressed=" + total);
            Console.WriteLine("size=" + new FileInfo(zipPath).Length);
        }

        private static void ReadExact(Stream stream, byte[] buffer, int offset, int count)
        {
            int done = 0;
            while (done < count)
            {
                int read = stream.Read(buffer, offset + done, count - done);
                if (read <= 0) throw new EndOfStreamException();
                done += read;
            }
        }

        private static string ToHex(byte[] data)
        {
            StringBuilder sb = new StringBuilder(data.Length * 2);
            foreach (byte b in data) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }

        private sealed class SubStream : Stream
        {
            private readonly FileStream _base;
            private readonly long _start;
            private readonly long _length;
            private long _position;

            public SubStream(FileStream baseStream, long start, long length)
            {
                _base = baseStream;
                _start = start;
                _length = length;
            }

            public override bool CanRead { get { return true; } }
            public override bool CanSeek { get { return true; } }
            public override bool CanWrite { get { return false; } }
            public override long Length { get { return _length; } }
            public override long Position
            {
                get { return _position; }
                set { _position = value; }
            }

            public override int Read(byte[] buffer, int offset, int count)
            {
                if (_position >= _length) return 0;
                int want = (int)Math.Min(count, _length - _position);
                _base.Position = _start + _position;
                int read = _base.Read(buffer, offset, want);
                _position += read;
                return read;
            }

            public override long Seek(long offset, SeekOrigin origin)
            {
                long target = origin == SeekOrigin.Begin ? offset : (origin == SeekOrigin.Current ? _position + offset : _length + offset);
                if (target < 0 || target > _length) throw new IOException("越界");
                _position = target;
                return _position;
            }

            public override void Flush() { }
            public override void SetLength(long value) { throw new NotSupportedException(); }
            public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
        }
    }
}
