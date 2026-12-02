<#
.SYNOPSIS
Inspects live Obsidian Windows HWNDs via Win32 SHGetPropertyStoreForWindow.

.DESCRIPTION
Lists every visible top-level window belonging to Obsidian.exe and prints its
Windows Shell taskbar properties (AppUserModel.ID, RelaunchCommand,
RelaunchIconResource, RelaunchDisplayNameResource).
#>

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$csharp = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class TaskbarInspector {
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PROPERTYKEY {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    public struct PROPVARIANT {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr ptrVal;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPropertyStore {
        [PreserveSig] int GetCount(out uint cProps);
        [PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
        [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        [PreserveSig] int Commit();
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("shell32.dll")]
    private static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid riid, out IPropertyStore ppv);

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PROPVARIANT pvar);

    private static readonly Guid IID_IPropertyStore = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    private static readonly Guid FMTID_AppUserModel = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");

    private static string ReadStringProp(IPropertyStore store, uint pid) {
        var key = new PROPERTYKEY { fmtid = FMTID_AppUserModel, pid = pid };
        PROPVARIANT pv;
        int hr = store.GetValue(ref key, out pv);
        if (hr != 0) return "<hr=0x" + hr.ToString("X") + ">";
        try {
            if (pv.vt == 31 && pv.ptrVal != IntPtr.Zero) { // VT_LPWSTR
                return Marshal.PtrToStringUni(pv.ptrVal);
            }
            if (pv.vt == 0) return "<unset>";
            return "<vt=" + pv.vt + ">";
        } finally {
            PropVariantClear(ref pv);
        }
    }

    public static List<Dictionary<string, string>> InspectObsidianWindows() {
        var pids = new HashSet<uint>();
        foreach (var proc in Process.GetProcessesByName("Obsidian")) {
            pids.Add((uint)proc.Id);
        }

        var results = new List<Dictionary<string, string>>();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (!pids.Contains(pid)) return true;

            var sb = new StringBuilder(512);
            GetWindowText(hWnd, sb, sb.Capacity);
            string title = sb.ToString();
            if (string.IsNullOrWhiteSpace(title)) return true;

            var row = new Dictionary<string, string>();
            row["HWND"] = "0x" + hWnd.ToInt64().ToString("X");
            row["PID"] = pid.ToString();
            row["Title"] = title;

            Guid iid = IID_IPropertyStore;
            IPropertyStore store;
            int hr = SHGetPropertyStoreForWindow(hWnd, ref iid, out store);
            if (hr == 0 && store != null) {
                uint count;
                store.GetCount(out count);
                row["PropCount"] = count.ToString();
                row["AppUserModel.ID"] = ReadStringProp(store, 5);
                row["RelaunchCommand"] = ReadStringProp(store, 2);
                row["RelaunchIconResource"] = ReadStringProp(store, 3);
                row["RelaunchDisplayNameResource"] = ReadStringProp(store, 4);
                Marshal.ReleaseComObject(store);
            } else {
                row["PropCount"] = "ERROR (0x" + hr.ToString("X") + ")";
            }

            results.Add(row);
            return true;
        }, IntPtr.Zero);

        return results;
    }
}
"@

Add-Type -TypeDefinition $csharp -Language CSharp

$rows = [TaskbarInspector]::InspectObsidianWindows()
if ($rows.Count -eq 0) {
    Write-Host "No visible Obsidian windows found." -ForegroundColor Yellow
    exit 0
}

foreach ($row in $rows) {
    Write-Host "------------------------------------------------------------"
    Write-Host ("HWND      : {0} (PID {1})" -f $row["HWND"], $row["PID"])
    Write-Host ("Title     : {0}" -f $row["Title"])
    Write-Host ("PropCount : {0}" -f $row["PropCount"])
    Write-Host ("AppID     : {0}" -f $row["AppUserModel.ID"])
    Write-Host ("Display   : {0}" -f $row["RelaunchDisplayNameResource"])
    Write-Host ("Icon      : {0}" -f $row["RelaunchIconResource"])
    Write-Host ("Command   : {0}" -f $row["RelaunchCommand"])
}
