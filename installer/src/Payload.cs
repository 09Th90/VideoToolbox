// @version 4.22.5

using System;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;

namespace VideoToolbox.Setup
{
    internal sealed class PayloadInfo
    {
        public long Offset;
        public long Length;
        public byte[] Sha256;
        public long UncompressedBytes;
        public int FileCount;
        /// <summary>载荷内已随包完整 Python 引擎（resources\python-engine\src\agent_cli.py）。</summary>
        public bool HasBundledEngine;
    }

    /// <summary>
    /// 自研安装包载荷读取器。
    /// 安装器 exe 尾部追加 ZIP，最后 64 字节为索引：
    ///   16 字节魔数 + 8 字节 ZIP 偏移 + 8 字节 ZIP 长度 + 32 字节 SHA-256。
    /// 不依赖任何第三方自解压/安装框架。
    /// </summary>
    internal static class Payload
    {
        private const int FooterSize = 64;
        private static readonly byte[] Magic = new byte[]
        {
            (byte)'V', (byte)'T', (byte)'B', (byte)'O', (byte)'X',
            (byte)'P', (byte)'A', (byte)'Y', (byte)'L', (byte)'O', (byte)'A', (byte)'D',
            (byte)'1', 0, 0, 0
        };

        public static PayloadInfo Read(string exePath)
        {
            using (FileStream fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (fs.Length < FooterSize + 4)
                    throw new InvalidDataException("安装包不完整：找不到自研载荷索引。");

                fs.Seek(-FooterSize, SeekOrigin.End);
                byte[] footer = new byte[FooterSize];
                ReadExact(fs, footer, 0, footer.Length);

                for (int i = 0; i < Magic.Length; i++)
                {
                    if (footer[i] != Magic[i])
                        throw new InvalidDataException("安装包不完整：载荷索引魔数不匹配。");
                }

                long offset = BitConverter.ToInt64(footer, 16);
                long length = BitConverter.ToInt64(footer, 24);
                byte[] sha = new byte[32];
                Array.Copy(footer, 32, sha, 0, 32);

                if (offset < 0 || length <= 0 || offset + length > fs.Length - FooterSize)
                    throw new InvalidDataException("安装包不完整：载荷偏移越界。");

                PayloadInfo info = new PayloadInfo();
                info.Offset = offset;
                info.Length = length;
                info.Sha256 = sha;

                using (SubStream sub = new SubStream(fs, offset, length))
                using (ZipArchive archive = new ZipArchive(sub, ZipArchiveMode.Read, true))
                {
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        if (entry.FullName.EndsWith("/", StringComparison.Ordinal)) continue;
                        info.FileCount++;
                        info.UncompressedBytes += entry.Length;
                        if (string.Equals(entry.FullName.Replace('\\', '/'),
                            "resources/python-engine/src/agent_cli.py", StringComparison.OrdinalIgnoreCase))
                            info.HasBundledEngine = true;
                    }
                }
                return info;
            }
        }

        /// <summary>校验载荷 SHA-256；损坏的安装包必须在写盘前拒绝。</summary>
        public static void Verify(string exePath, PayloadInfo info, Action<int, string> progress)
        {
            using (FileStream fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (SHA256 sha = SHA256.Create())
            {
                fs.Seek(info.Offset, SeekOrigin.Begin);
                byte[] buffer = new byte[1024 * 1024];
                long remaining = info.Length;
                long done = 0;
                while (remaining > 0)
                {
                    int want = (int)Math.Min(buffer.Length, remaining);
                    int read = fs.Read(buffer, 0, want);
                    if (read <= 0) throw new InvalidDataException("安装包在读取过程中提前结束。");
                    sha.TransformBlock(buffer, 0, read, null, 0);
                    remaining -= read;
                    done += read;
                    if (progress != null && info.Length > 0)
                        progress((int)(done * 100 / info.Length), "校验安装包完整性");
                }
                sha.TransformFinalBlock(new byte[0], 0, 0);
                byte[] actual = sha.Hash;
                int diff = 0;
                for (int i = 0; i < 32; i++) diff |= actual[i] ^ info.Sha256[i];
                if (diff != 0)
                    throw new InvalidDataException("安装包校验失败：SHA-256 不匹配，请重新下载。");
            }
        }

        public static ZipArchive Open(string exePath, PayloadInfo info, out SubStream sub)
        {
            FileStream fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read);
            sub = new SubStream(fs, info.Offset, info.Length);
            return new ZipArchive(sub, ZipArchiveMode.Read, true);
        }

        internal static void ReadExact(Stream stream, byte[] buffer, int offset, int count)
        {
            int done = 0;
            while (done < count)
            {
                int read = stream.Read(buffer, offset + done, count - done);
                if (read <= 0) throw new EndOfStreamException("读取安装包时提前结束。");
                done += read;
            }
        }

        /// <summary>把文件流中 [start, start+length) 映射成可随机访问的只读流。</summary>
        internal sealed class SubStream : Stream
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
                _position = 0;
            }

            public override bool CanRead { get { return true; } }
            public override bool CanSeek { get { return true; } }
            public override bool CanWrite { get { return false; } }
            public override long Length { get { return _length; } }

            public override long Position
            {
                get { return _position; }
                set
                {
                    if (value < 0 || value > _length) throw new ArgumentOutOfRangeException("value");
                    _position = value;
                }
            }

            public override int Read(byte[] buffer, int offset, int count)
            {
                if (_position >= _length) return 0;
                int want = (int)Math.Min(count, _length - _position);
                _base.Position = _start + _position;
                int read = _base.Read(buffer, offset, want);
                if (read > 0) _position += read;
                return read;
            }

            public override long Seek(long offset, SeekOrigin origin)
            {
                long target;
                if (origin == SeekOrigin.Begin) target = offset;
                else if (origin == SeekOrigin.Current) target = _position + offset;
                else target = _length + offset;
                if (target < 0 || target > _length) throw new IOException("载荷流定位越界。");
                _position = target;
                return _position;
            }

            public override void Flush() { }
            public override void SetLength(long value) { throw new NotSupportedException(); }
            public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }

            protected override void Dispose(bool disposing)
            {
                if (disposing && _base != null)
                {
                    // 只关闭边界流，不关闭共享的底层文件流；由调用方负责。
                }
                base.Dispose(disposing);
            }
        }
    }
}
