// @version 4.22.5

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace VideoToolbox.Build
{
    /// <summary>
    /// 自研 PE 资源补丁器：替换 exe 图标（RT_ICON / RT_GROUP_ICON）与版本信息（RT_VERSION）。
    /// 只调用 kernel32 的资源 API，不依赖 rcedit / signtool / 任何第三方工具。
    /// 用法：ResourcePatcher patch <exe> <ico> <version> <product> <description> <company> <originalFilename>
    /// </summary>
    internal static class ResourcePatcher
    {
        private const int RtIcon = 3;
        private const int RtGroupIcon = 14;
        private const int RtVersion = 16;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr BeginUpdateResource(string fileName, bool deleteExistingResources);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool UpdateResource(IntPtr update, IntPtr type, IntPtr name, ushort language,
            byte[] data, uint dataSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool EndUpdateResource(IntPtr update, bool discard);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibraryEx(string fileName, IntPtr file, uint flags);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool FreeLibrary(IntPtr module);

        private delegate bool EnumResNameProc(IntPtr module, IntPtr type, IntPtr name, IntPtr param);
        private delegate bool EnumResLangProc(IntPtr module, IntPtr type, IntPtr name, ushort language, IntPtr param);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool EnumResourceNames(IntPtr module, IntPtr type, EnumResNameProc callback, IntPtr param);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool EnumResourceLanguages(IntPtr module, IntPtr type, IntPtr name,
            EnumResLangProc callback, IntPtr param);

        private static int Main(string[] args)
        {
            try
            {
                if (args.Length >= 8 && args[0] == "patch")
                {
                    Patch(args[1], args[2], args[3], args[4], args[5], args[6], args[7]);
                    return 0;
                }
                Console.Error.WriteLine("用法：ResourcePatcher patch <exe> <ico> <version> <product> <description> <company> <originalFilename>");
                return 1;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("资源补丁失败：" + ex.Message);
                return 1;
            }
        }

        private static void Patch(string exePath, string icoPath, string version, string product,
            string description, string company, string originalFilename)
        {
            exePath = Path.GetFullPath(exePath);
            icoPath = Path.GetFullPath(icoPath);
            if (!File.Exists(exePath)) throw new FileNotFoundException("找不到 exe", exePath);
            if (!File.Exists(icoPath)) throw new FileNotFoundException("找不到 ico", icoPath);

            List<IconImage> icons = ReadIco(icoPath);
            List<ResourceRef> existing = new List<ResourceRef>();
            existing.AddRange(Collect(exePath, RtIcon));
            existing.AddRange(Collect(exePath, RtGroupIcon));
            existing.AddRange(Collect(exePath, RtVersion));

            IntPtr update = BeginUpdateResource(exePath, false);
            if (update == IntPtr.Zero) ThrowLastError("BeginUpdateResource");

            try
            {
                foreach (ResourceRef resource in existing)
                {
                    IntPtr namePtr = resource.GetNamePtr();
                    try
                    {
                        if (!UpdateResource(update, new IntPtr(resource.Type), namePtr, resource.Language, null, 0))
                            ThrowLastError("删除旧资源 type=" + resource.Type + " name=" + resource.NameText);
                    }
                    finally
                    {
                        resource.FreeNamePtr(namePtr);
                    }
                }

                for (int i = 0; i < icons.Count; i++)
                {
                    IntPtr name = new IntPtr(i + 1);
                    if (!UpdateResource(update, new IntPtr(RtIcon), name, 0, icons[i].Data, (uint)icons[i].Data.Length))
                        ThrowLastError("写入 RT_ICON " + (i + 1));
                }

                byte[] group = BuildGroupIcon(icons);
                if (!UpdateResource(update, new IntPtr(RtGroupIcon), new IntPtr(1), 0, group, (uint)group.Length))
                    ThrowLastError("写入 RT_GROUP_ICON");

                byte[] versionData = BuildVersionInfo(version, product, description, company, originalFilename);
                if (!UpdateResource(update, new IntPtr(RtVersion), new IntPtr(1), 0, versionData, (uint)versionData.Length))
                    ThrowLastError("写入 RT_VERSION");

                if (!EndUpdateResource(update, false)) ThrowLastError("EndUpdateResource");
                update = IntPtr.Zero;

                // 自检：图标可提取、版本可读取。
                using (Icon icon = Icon.ExtractAssociatedIcon(exePath))
                {
                    if (icon == null) throw new InvalidOperationException("图标写入后无法提取。");
                }
                FileVersionInfo info = FileVersionInfo.GetVersionInfo(exePath);
                Console.WriteLine("icon=ok");
                Console.WriteLine("fileVersion=" + info.FileVersion);
                Console.WriteLine("productVersion=" + info.ProductVersion);
                Console.WriteLine("productName=" + info.ProductName);
                Console.WriteLine("fileDescription=" + info.FileDescription);
                Console.WriteLine("companyName=" + info.CompanyName);
            }
            finally
            {
                if (update != IntPtr.Zero)
                {
                    try { EndUpdateResource(update, true); }
                    catch { }
                }
            }
        }

        private static void ThrowLastError(string action)
        {
            int code = Marshal.GetLastWin32Error();
            throw new InvalidOperationException(action + " 失败，Win32 错误码 " + code);
        }

        // ---------------- 图标 ----------------

        private static List<IconImage> ReadIco(string path)
        {
            byte[] bytes = File.ReadAllBytes(path);
            if (bytes.Length < 6) throw new InvalidDataException("ICO 文件太短。");
            int count = BitConverter.ToUInt16(bytes, 4);
            if (count <= 0) throw new InvalidDataException("ICO 不包含图像。");

            List<IconImage> list = new List<IconImage>();
            for (int i = 0; i < count; i++)
            {
                int entry = 6 + i * 16;
                if (entry + 16 > bytes.Length) throw new InvalidDataException("ICO 目录越界。");
                int width = bytes[entry] == 0 ? 256 : bytes[entry];
                int height = bytes[entry + 1] == 0 ? 256 : bytes[entry + 1];
                int colorCount = bytes[entry + 2];
                int planes = BitConverter.ToUInt16(bytes, entry + 4);
                int bitCount = BitConverter.ToUInt16(bytes, entry + 6);
                int size = BitConverter.ToInt32(bytes, entry + 8);
                int offset = BitConverter.ToInt32(bytes, entry + 12);
                if (size <= 0 || offset < 0 || offset + size > bytes.Length)
                    throw new InvalidDataException("ICO 图像数据越界。");

                IconImage image = new IconImage();
                image.Width = width;
                image.Height = height;
                image.ColorCount = colorCount;
                image.Planes = (ushort)planes;
                image.BitCount = (ushort)bitCount;
                image.Data = new byte[size];
                Array.Copy(bytes, offset, image.Data, 0, size);
                list.Add(image);
            }
            return list;
        }

        private static byte[] BuildGroupIcon(List<IconImage> icons)
        {
            byte[] data = new byte[6 + icons.Count * 14];
            data[0] = 0; data[1] = 0;
            data[2] = 1; data[3] = 0;
            data[4] = (byte)(icons.Count & 0xFF);
            data[5] = (byte)((icons.Count >> 8) & 0xFF);

            for (int i = 0; i < icons.Count; i++)
            {
                int p = 6 + i * 14;
                IconImage image = icons[i];
                data[p] = (byte)(image.Width >= 256 ? 0 : image.Width);
                data[p + 1] = (byte)(image.Height >= 256 ? 0 : image.Height);
                data[p + 2] = (byte)image.ColorCount;
                data[p + 3] = 0;
                data[p + 4] = (byte)(image.Planes & 0xFF);
                data[p + 5] = (byte)((image.Planes >> 8) & 0xFF);
                data[p + 6] = (byte)(image.BitCount & 0xFF);
                data[p + 7] = (byte)((image.BitCount >> 8) & 0xFF);
                Array.Copy(BitConverter.GetBytes((uint)image.Data.Length), 0, data, p + 8, 4);
                data[p + 12] = (byte)((i + 1) & 0xFF);
                data[p + 13] = (byte)(((i + 1) >> 8) & 0xFF);
            }
            return data;
        }

        private sealed class IconImage
        {
            public int Width;
            public int Height;
            public int ColorCount;
            public ushort Planes;
            public ushort BitCount;
            public byte[] Data;
        }

        // ---------------- 资源枚举 ----------------

        private sealed class ResourceRef
        {
            public int Type;
            public bool NameIsId;
            public int NameId;
            public string NameText;
            public ushort Language;

            public IntPtr GetNamePtr()
            {
                return NameIsId ? new IntPtr(NameId) : Marshal.StringToHGlobalUni(NameText);
            }

            public void FreeNamePtr(IntPtr ptr)
            {
                if (!NameIsId && ptr != IntPtr.Zero) Marshal.FreeHGlobal(ptr);
            }
        }

        private sealed class ResourceName
        {
            public bool IsId;
            public int Id;
            public string Text;
        }

        private sealed class Collector
        {
            public readonly List<ResourceName> Names = new List<ResourceName>();
            public readonly List<ushort> Languages = new List<ushort>();

            public bool OnName(IntPtr module, IntPtr type, IntPtr name, IntPtr param)
            {
                ResourceName item = new ResourceName();
                if (IsIntResource(name))
                {
                    item.IsId = true;
                    item.Id = (int)name.ToInt64();
                }
                else
                {
                    item.IsId = false;
                    item.Text = Marshal.PtrToStringUni(name);
                }
                Names.Add(item);
                return true;
            }

            public bool OnLanguage(IntPtr module, IntPtr type, IntPtr name, ushort language, IntPtr param)
            {
                Languages.Add(language);
                return true;
            }
        }

        private static List<ResourceRef> Collect(string exePath, int type)
        {
            List<ResourceRef> result = new List<ResourceRef>();
            const uint LoadLibraryAsDataFile = 0x00000002;
            const uint LoadLibraryAsImageResource = 0x00000020;
            IntPtr module = LoadLibraryEx(exePath, IntPtr.Zero, LoadLibraryAsDataFile | LoadLibraryAsImageResource);
            if (module == IntPtr.Zero) ThrowLastError("LoadLibraryEx");

            try
            {
                Collector collector = new Collector();
                EnumResNameProc nameProc = new EnumResNameProc(collector.OnName);
                EnumResourceNames(module, new IntPtr(type), nameProc, IntPtr.Zero);
                GC.KeepAlive(nameProc);

                foreach (ResourceName name in collector.Names)
                {
                    collector.Languages.Clear();
                    IntPtr namePtr = name.IsId ? new IntPtr(name.Id) : Marshal.StringToHGlobalUni(name.Text);
                    try
                    {
                        EnumResLangProc langProc = new EnumResLangProc(collector.OnLanguage);
                        EnumResourceLanguages(module, new IntPtr(type), namePtr, langProc, IntPtr.Zero);
                        GC.KeepAlive(langProc);
                    }
                    finally
                    {
                        if (!name.IsId) Marshal.FreeHGlobal(namePtr);
                    }

                    if (collector.Languages.Count == 0)
                    {
                        ResourceRef r = new ResourceRef();
                        r.Type = type;
                        r.NameIsId = name.IsId;
                        r.NameId = name.Id;
                        r.NameText = name.Text;
                        r.Language = 0;
                        result.Add(r);
                    }
                    else
                    {
                        foreach (ushort lang in collector.Languages)
                        {
                            ResourceRef r = new ResourceRef();
                            r.Type = type;
                            r.NameIsId = name.IsId;
                            r.NameId = name.Id;
                            r.NameText = name.Text;
                            r.Language = lang;
                            result.Add(r);
                        }
                    }
                }
            }
            finally
            {
                FreeLibrary(module);
            }
            return result;
        }

        private static bool IsIntResource(IntPtr name)
        {
            return (name.ToInt64() >> 16) == 0;
        }

        // ---------------- 版本信息 ----------------

        private static byte[] BuildVersionInfo(string version, string product, string description,
            string company, string originalFilename)
        {
            Version v;
            if (!Version.TryParse(version, out v)) v = new Version(1, 0, 0, 0);
            if (v.Build < 0) v = new Version(v.Major, v.Minor, 0, 0);
            if (v.Revision < 0) v = new Version(v.Major, v.Minor, v.Build, 0);

            byte[] fixedInfo = BuildFixedFileInfo(v);

            byte[][] strings = new byte[][]
            {
                BuildString("CompanyName", company),
                BuildString("FileDescription", description),
                BuildString("FileVersion", v.Major + "." + v.Minor + "." + v.Build + "." + v.Revision),
                BuildString("InternalName", product),
                BuildString("LegalCopyright", "Copyright © 2026 " + company),
                BuildString("OriginalFilename", originalFilename),
                BuildString("ProductName", product),
                BuildString("ProductVersion", v.Major + "." + v.Minor + "." + v.Build + "." + v.Revision)
            };

            byte[] table = BuildBlock(1, 0, "080404B0", null, strings);
            byte[] stringFileInfo = BuildBlock(1, 0, "StringFileInfo", null, new byte[][] { table });
            byte[] var = BuildBlock(0, 4, "Translation", BitConverter.GetBytes((uint)(0x0804 | (1200 << 16))), null);
            byte[] varFileInfo = BuildBlock(1, 0, "VarFileInfo", null, new byte[][] { var });

            return BuildBlock(0, 52, "VS_VERSION_INFO", fixedInfo, new byte[][] { stringFileInfo, varFileInfo });
        }

        private static byte[] BuildFixedFileInfo(Version v)
        {
            byte[] data = new byte[52];
            using (MemoryStream ms = new MemoryStream(data))
            using (BinaryWriter bw = new BinaryWriter(ms))
            {
                bw.Write(0xFEEF04BDu);
                bw.Write(0x00010000u);
                bw.Write((uint)((v.Major << 16) | v.Minor));
                bw.Write((uint)((v.Build << 16) | v.Revision));
                bw.Write((uint)((v.Major << 16) | v.Minor));
                bw.Write((uint)((v.Build << 16) | v.Revision));
                bw.Write(0x0000003Fu);
                bw.Write(0u);
                bw.Write(0x00040004u);
                bw.Write(1u);
                bw.Write(0u);
                bw.Write(0u);
                bw.Write(0u);
            }
            return data;
        }

        private static byte[] BuildString(string key, string value)
        {
            byte[] valueBytes = Encoding.Unicode.GetBytes(value ?? string.Empty);
            byte[] withNull = new byte[valueBytes.Length + 2];
            Array.Copy(valueBytes, withNull, valueBytes.Length);
            return BuildBlock(1, (ushort)((value ?? string.Empty).Length + 1), key, withNull, null);
        }

        private static byte[] BuildBlock(ushort type, ushort valueLength, string key, byte[] value, byte[][] children)
        {
            using (MemoryStream ms = new MemoryStream())
            using (BinaryWriter bw = new BinaryWriter(ms))
            {
                bw.Write((ushort)0);
                bw.Write(valueLength);
                bw.Write(type);
                WriteKey(bw, key);
                Pad4(bw);
                if (value != null && value.Length > 0)
                {
                    bw.Write(value);
                    Pad4(bw);
                }
                if (children != null)
                {
                    foreach (byte[] child in children)
                        bw.Write(child);
                }
                bw.Flush();
                byte[] all = ms.ToArray();
                int length = all.Length;
                all[0] = (byte)(length & 0xFF);
                all[1] = (byte)((length >> 8) & 0xFF);
                return all;
            }
        }

        private static void WriteKey(BinaryWriter bw, string key)
        {
            bw.Write(Encoding.Unicode.GetBytes(key));
            bw.Write((ushort)0);
        }

        private static void Pad4(BinaryWriter bw)
        {
            long pos = bw.BaseStream.Position;
            int pad = (int)((4 - (pos % 4)) % 4);
            for (int i = 0; i < pad; i++) bw.Write((byte)0);
        }
    }
}
