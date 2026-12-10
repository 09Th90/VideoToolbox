// @version 4.22.5

using System;
using System.Runtime.InteropServices;

namespace VideoToolbox.Setup
{
    /// <summary>只调用 Windows 自带 API，不引入任何第三方组件。</summary>
    internal static class Native
    {
        public const int WmNcLButtonDown = 0x00A1;
        public const int HtCaption = 0x0002;
        private const int DwmwaWindowCornerPreference = 33;
        private const int DwmwcpRound = 2;

        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern IntPtr SendMessageTimeout(IntPtr hWnd, int msg, IntPtr wParam,
            string lParam, int flags, int timeout, out IntPtr result);

        [DllImport("shell32.dll")]
        private static extern void SHChangeNotify(int eventId, int flags, IntPtr item1, IntPtr item2);

        /// <summary>Windows 11 圆角；Windows 10 调用失败时静默忽略。</summary>
        public static void EnableRoundedCorners(IntPtr hwnd)
        {
            try
            {
                int preference = DwmwcpRound;
                DwmSetWindowAttribute(hwnd, DwmwaWindowCornerPreference, ref preference, sizeof(int));
            }
            catch
            {
                // 旧系统没有该 DWM 属性，保持直角即可。
            }
        }

        /// <summary>把鼠标拖动交给系统标题栏逻辑，实现无边框窗口拖动。</summary>
        public static void DragWindow(IntPtr hwnd)
        {
            ReleaseCapture();
            SendMessage(hwnd, WmNcLButtonDown, (IntPtr)HtCaption, IntPtr.Zero);
        }

        /// <summary>通知资源管理器刷新图标/快捷方式。</summary>
        public static void NotifyShellChanged()
        {
            const int ShcneAssocChanged = 0x08000000;
            const int ShcnfIdList = 0x0000;
            try
            {
                SHChangeNotify(ShcneAssocChanged, ShcnfIdList, IntPtr.Zero, IntPtr.Zero);
            }
            catch
            {
            }
        }
    }
}
