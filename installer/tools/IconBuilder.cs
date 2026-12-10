// @version 4.22.5

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

namespace VideoToolbox.Build
{
    /// <summary>
    /// 自研图标生成器：用 GDI+ 绘制品牌标记（绿色圆角方块 + 白色播放键），
    /// 并自行封装多尺寸 .ico（16–256，BMP/PNG 混合），不依赖任何图标库。
    /// </summary>
    internal static class IconBuilder
    {
        private static readonly int[] Sizes = new int[] { 16, 20, 24, 32, 40, 48, 64, 128, 256 };

        private static int Main(string[] args)
        {
            try
            {
                if (args.Length < 2)
                {
                    Console.Error.WriteLine("用法：IconBuilder <output.ico> <output-256.png> [output-1024.png]");
                    return 1;
                }

                string icoPath = Path.GetFullPath(args[0]);
                string png256Path = Path.GetFullPath(args[1]);
                string png1024Path = args.Length > 2 ? Path.GetFullPath(args[2]) : null;

                Directory.CreateDirectory(Path.GetDirectoryName(icoPath));
                Directory.CreateDirectory(Path.GetDirectoryName(png256Path));

                using (Bitmap master = RenderMaster(1024))
                {
                    if (png1024Path != null)
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(png1024Path));
                        master.Save(png1024Path, ImageFormat.Png);
                    }

                    using (Bitmap png256 = Resize(master, 256))
                        png256.Save(png256Path, ImageFormat.Png);

                    List<IconFrame> frames = new List<IconFrame>();
                    foreach (int size in Sizes)
                    {
                        using (Bitmap bitmap = Resize(master, size))
                        {
                            IconFrame frame = new IconFrame();
                            frame.Width = size;
                            frame.Height = size;
                            frame.Png = size >= 128;
                            frame.Data = frame.Png ? EncodePng(bitmap) : EncodeDib(bitmap);
                            frames.Add(frame);
                        }
                    }
                    WriteIco(icoPath, frames);
                }

                Console.WriteLine("ico=" + icoPath);
                Console.WriteLine("png256=" + png256Path);
                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("图标生成失败：" + ex);
                return 1;
            }
        }

        private static Bitmap RenderMaster(int size)
        {
            Bitmap bitmap = new Bitmap(size, size, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(bitmap))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.Clear(Color.Transparent);

                float margin = size * 0.038f;
                RectangleF rect = new RectangleF(margin, margin, size - margin * 2, size - margin * 2);
                float radius = size * 0.205f;

                using (GraphicsPath path = Round(rect, radius))
                using (LinearGradientBrush brush = new LinearGradientBrush(rect,
                    Color.FromArgb(91, 224, 144), Color.FromArgb(37, 158, 88), 48f))
                {
                    g.FillPath(brush, path);
                }

                // 顶部高光，给纯色图标一点体积感
                RectangleF gloss = new RectangleF(rect.X + size * 0.055f, rect.Y + size * 0.045f,
                    rect.Width - size * 0.11f, rect.Height * 0.46f);
                using (GraphicsPath gp = Round(gloss, radius * 0.86f))
                using (LinearGradientBrush glossBrush = new LinearGradientBrush(gloss,
                    Color.FromArgb(44, 255, 255, 255), Color.FromArgb(4, 255, 255, 255), 90f))
                {
                    g.FillPath(glossBrush, gp);
                }

                // 白色播放三角，略偏右保持视觉居中
                float cx = rect.X + rect.Width * 0.535f;
                float cy = rect.Y + rect.Height * 0.5f;
                float half = rect.Width * 0.178f;
                PointF[] tri = new PointF[]
                {
                    new PointF(cx - half * 0.74f, cy - half),
                    new PointF(cx - half * 0.74f, cy + half),
                    new PointF(cx + half * 1.06f, cy)
                };

                using (GraphicsPath shadow = new GraphicsPath())
                {
                    PointF[] offset = new PointF[tri.Length];
                    for (int i = 0; i < tri.Length; i++)
                        offset[i] = new PointF(tri[i].X + size * 0.008f, tri[i].Y + size * 0.014f);
                    shadow.AddPolygon(offset);
                    using (SolidBrush sb = new SolidBrush(Color.FromArgb(36, 0, 0, 0)))
                        g.FillPath(sb, shadow);
                }
                using (SolidBrush white = new SolidBrush(Color.White))
                    g.FillPolygon(white, tri);

                using (Pen edge = new Pen(Color.FromArgb(46, 255, 255, 255), Math.Max(1f, size * 0.0045f)))
                using (GraphicsPath path = Round(rect, radius))
                    g.DrawPath(edge, path);
            }
            return bitmap;
        }

        private static Bitmap Resize(Bitmap source, int size)
        {
            Bitmap target = new Bitmap(size, size, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(target))
            {
                g.SmoothingMode = SmoothingMode.HighQuality;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.CompositingQuality = CompositingQuality.HighQuality;
                g.Clear(Color.Transparent);
                g.DrawImage(source, new Rectangle(0, 0, size, size));
            }
            return target;
        }

        private static GraphicsPath Round(RectangleF rect, float radius)
        {
            GraphicsPath path = new GraphicsPath();
            float d = radius * 2f;
            path.AddArc(rect.X, rect.Y, d, d, 180, 90);
            path.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
            path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
            path.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        private static byte[] EncodePng(Bitmap bitmap)
        {
            using (MemoryStream ms = new MemoryStream())
            {
                bitmap.Save(ms, ImageFormat.Png);
                return ms.ToArray();
            }
        }

        /// <summary>ICO 内嵌 32bpp DIB：BITMAPINFOHEADER + 自下而上的 BGRA + 1bpp AND 掩码。</summary>
        private static byte[] EncodeDib(Bitmap bitmap)
        {
            int w = bitmap.Width;
            int h = bitmap.Height;
            int maskStride = ((w + 31) / 32) * 4;
            int xorSize = w * h * 4;
            int andSize = maskStride * h;
            byte[] data = new byte[40 + xorSize + andSize];

            using (MemoryStream ms = new MemoryStream(data))
            using (BinaryWriter bw = new BinaryWriter(ms))
            {
                bw.Write(40);          // biSize
                bw.Write(w);           // biWidth
                bw.Write(h * 2);       // biHeight（XOR + AND）
                bw.Write((short)1);    // biPlanes
                bw.Write((short)32);   // biBitCount
                bw.Write(0);           // biCompression BI_RGB
                bw.Write(xorSize);
                bw.Write(0); bw.Write(0); bw.Write(0); bw.Write(0);

                BitmapData bd = bitmap.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly,
                    PixelFormat.Format32bppArgb);
                try
                {
                    byte[] row = new byte[w * 4];
                    for (int y = h - 1; y >= 0; y--)
                    {
                        System.Runtime.InteropServices.Marshal.Copy(
                            IntPtr.Add(bd.Scan0, y * bd.Stride), row, 0, row.Length);
                        bw.Write(row);
                    }
                }
                finally
                {
                    bitmap.UnlockBits(bd);
                }

                // AND 掩码全 0：透明度完全交给 32bpp 的 alpha 通道。
                bw.Write(new byte[andSize]);
            }
            return data;
        }

        private static void WriteIco(string path, List<IconFrame> frames)
        {
            using (FileStream fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None))
            using (BinaryWriter bw = new BinaryWriter(fs))
            {
                bw.Write((short)0);
                bw.Write((short)1);
                bw.Write((short)frames.Count);

                int offset = 6 + frames.Count * 16;
                foreach (IconFrame frame in frames)
                {
                    bw.Write((byte)(frame.Width >= 256 ? 0 : frame.Width));
                    bw.Write((byte)(frame.Height >= 256 ? 0 : frame.Height));
                    bw.Write((byte)0);
                    bw.Write((byte)0);
                    bw.Write((short)1);
                    bw.Write((short)32);
                    bw.Write(frame.Data.Length);
                    bw.Write(offset);
                    offset += frame.Data.Length;
                }

                foreach (IconFrame frame in frames)
                    bw.Write(frame.Data);
            }
        }

        private sealed class IconFrame
        {
            public int Width;
            public int Height;
            public bool Png;
            public byte[] Data;
        }
    }
}
