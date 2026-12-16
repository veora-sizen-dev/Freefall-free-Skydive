"""The focused text control on Windows, for the CLI's safety gate (#1260).

Space, Return and typed text with a space press whatever has keyboard focus,
so the gate asks before them when it cannot name the focused element. The
server path gets focus from the client's reports; the CLI had nothing, so on
Windows every spaced `type` asked. This reads the focused window of the app
in front with GetGUIThreadInfo and names it only when it is a classic Edit or
RichEdit text control. Anything else, and anything uncertain, is None and
the gate still asks.

Never named:
- a password edit (ES_PASSWORD, or a password character set);
- a control outside the app in front, the console the CLI runs in, or this
  process (after a terminal confirmation the terminal is in front);
- focus read too soon after a line that may have moved it (`focused_brain`);
- an edit whose window caption would let Return through the gate's Return
  floor (a browser address bar's name): Return in a classic Edit still asks;
- an edit while its thread has a menu open (the menu bar after Alt, a
  context menu, the system menu) or is moving or sizing a window: the edit
  keeps focus, but typed letters pick menu items (`keyboard_target`).

The edit's own text is never read: for an Edit, the window text is what was
typed into it. Its name is the caption of the window it is in.

ctypes and user32 only, loaded on first use. Imported on every platform;
`focused_brain` changes nothing off Windows.
"""

from __future__ import annotations

import os
import sys
import time
from typing import Protocol

# The server's rule (server/dispatch.py FOCUS_REPORT_LAG_S): focus read this
# long after a line that may have moved it reflects that line.
FOCUS_REPORT_LAG_S = 1.2

# Classic Win32 text controls, by window class, compared casefolded. Edit is
# the system edit control; the RichEdit classes are its rich-text versions
# (riched20.dll, msftedit.dll; RichEditD2DPT is the one Notepad on Windows 11
# is reported to use).
TEXT_CLASSES = frozenset(
    c.casefold() for c in ("Edit", "RichEdit", "RichEdit20A", "RichEdit20W", "RICHEDIT50W", "RichEditD2DPT")
)
DIALOG_CLASS = "#32770"

ES_MULTILINE = 0x0004
ES_PASSWORD = 0x0020
GWL_STYLE = -16
GA_ROOT = 2
EM_GETPASSWORDCHAR = 0x00D2
SMTO_ABORTIFHUNG = 0x0002
SEND_TIMEOUT_MS = 100
MAX_CAPTION = 200

# GUITHREADINFO.flags: the thread is moving or sizing a window, or has a menu
# open (any menu, the system menu, a popup or context menu).
GUI_INMOVESIZE = 0x0002
GUI_INMENUMODE = 0x0004
GUI_SYSTEMMENUMODE = 0x0008
GUI_POPUPMENUMODE = 0x0010
MENU_OR_MOVE = GUI_INMOVESIZE | GUI_INMENUMODE | GUI_SYSTEMMENUMODE | GUI_POPUPMENUMODE


def keyboard_target(flags: int, focus: int, menu_owner: int) -> int:
    """The window typed keys reach, from GUITHREADINFO: its hwndFocus, or 0
    while a menu is open or a window is moved or sized. Then the focused
    window keeps focus, but letters pick menu items by their mnemonic."""
    if flags & MENU_OR_MOVE or menu_owner:
        return 0
    return focus


class Win32(Protocol):
    """The user32 calls `focused_text_control` makes (fakes in tests)."""

    def foreground(self) -> int: ...

    def thread_pid(self, hwnd: int) -> tuple[int, int]: ...

    def focus_of(self, thread: int) -> int: ...

    def root(self, hwnd: int) -> int: ...

    def class_name(self, hwnd: int) -> str: ...

    def caption(self, hwnd: int) -> str: ...

    def style(self, hwnd: int) -> int: ...

    def password_char(self, hwnd: int) -> int | None: ...

    def console(self) -> int: ...


def focused_text_control(api: Win32, own_pid: int | None = None) -> dict | None:
    """The focused control of the app in front as a gate element, {role,
    title, dialog?}, when it is a plain classic text control; else None."""
    own_pid = os.getpid() if own_pid is None else own_pid
    front = api.foreground()
    if not front or front == api.console():
        return None
    thread, pid = api.thread_pid(front)
    if not thread or not pid or pid == own_pid:
        return None
    hwnd = api.focus_of(thread)
    if not hwnd or api.thread_pid(hwnd)[1] != pid or api.root(hwnd) != front:
        return None
    if api.class_name(hwnd).casefold() not in TEXT_CLASSES:
        return None
    style = api.style(hwnd)
    if style & ES_PASSWORD or api.password_char(hwnd) != 0:
        return None  # a password field, or one that could not be asked
    el = {"role": "document" if style & ES_MULTILINE else "field"}
    caption = " ".join(api.caption(front).split())[:MAX_CAPTION]
    if caption:
        el["title"] = caption
        if api.class_name(front) == DIALOG_CLASS:
            el["dialog"] = caption
    from ..safety.gate import return_may_send

    if not return_may_send(el):
        # The caption is the window's, not the edit's: a window titled like
        # an address bar must not exempt Return from the gate's floor.
        return None
    return el


class User32:
    """The real calls, through ctypes."""

    def __init__(self) -> None:
        import ctypes
        from ctypes import wintypes

        class GUITHREADINFO(ctypes.Structure):
            _fields_ = [
                ("cbSize", wintypes.DWORD),
                ("flags", wintypes.DWORD),
                ("hwndActive", wintypes.HWND),
                ("hwndFocus", wintypes.HWND),
                ("hwndCapture", wintypes.HWND),
                ("hwndMenuOwner", wintypes.HWND),
                ("hwndMoveSize", wintypes.HWND),
                ("hwndCaret", wintypes.HWND),
                ("rcCaret", wintypes.RECT),
            ]

        self._ct, self._wt, self._info = ctypes, wintypes, GUITHREADINFO
        u = ctypes.WinDLL("user32", use_last_error=True)
        u.GetForegroundWindow.restype = wintypes.HWND
        u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        u.GetWindowThreadProcessId.restype = wintypes.DWORD
        u.GetGUIThreadInfo.argtypes = [wintypes.DWORD, ctypes.POINTER(GUITHREADINFO)]
        u.GetGUIThreadInfo.restype = wintypes.BOOL
        u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
        u.GetAncestor.restype = wintypes.HWND
        u.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u.GetClassNameW.restype = ctypes.c_int
        u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u.GetWindowTextW.restype = ctypes.c_int
        u.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
        u.GetWindowLongW.restype = wintypes.LONG
        u.SendMessageTimeoutW.argtypes = [
            wintypes.HWND,
            wintypes.UINT,
            wintypes.WPARAM,
            wintypes.LPARAM,
            wintypes.UINT,
            wintypes.UINT,
            ctypes.POINTER(ctypes.c_size_t),
        ]
        u.SendMessageTimeoutW.restype = ctypes.c_size_t
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.GetConsoleWindow.restype = wintypes.HWND
        self._u, self._k = u, k

    @staticmethod
    def _int(hwnd) -> int:
        return int(hwnd or 0)

    def foreground(self) -> int:
        return self._int(self._u.GetForegroundWindow())

    def thread_pid(self, hwnd: int) -> tuple[int, int]:
        pid = self._wt.DWORD(0)
        thread = self._u.GetWindowThreadProcessId(hwnd, self._ct.byref(pid))
        return int(thread), int(pid.value)

    def focus_of(self, thread: int) -> int:
        info = self._info()
        info.cbSize = self._ct.sizeof(self._info)
        if not self._u.GetGUIThreadInfo(thread, self._ct.byref(info)):
            return 0
        return keyboard_target(int(info.flags), self._int(info.hwndFocus), self._int(info.hwndMenuOwner))

    def root(self, hwnd: int) -> int:
        return self._int(self._u.GetAncestor(hwnd, GA_ROOT))

    def class_name(self, hwnd: int) -> str:
        buf = self._ct.create_unicode_buffer(256)
        n = self._u.GetClassNameW(hwnd, buf, len(buf))
        return buf.value if n > 0 else ""

    def caption(self, hwnd: int) -> str:
        # Called on the top-level window only, never on the edit itself.
        buf = self._ct.create_unicode_buffer(MAX_CAPTION + 1)
        n = self._u.GetWindowTextW(hwnd, buf, len(buf))
        return buf.value if n > 0 else ""

    def style(self, hwnd: int) -> int:
        return int(self._u.GetWindowLongW(hwnd, GWL_STYLE)) & 0xFFFFFFFF

    def password_char(self, hwnd: int) -> int | None:
        """EM_GETPASSWORDCHAR: 0 for a plain edit; None when it did not answer."""
        out = self._ct.c_size_t(0)
        ok = self._u.SendMessageTimeoutW(
            hwnd, EM_GETPASSWORDCHAR, 0, 0, SMTO_ABORTIFHUNG, SEND_TIMEOUT_MS, self._ct.byref(out)
        )
        return int(out.value) if ok else None

    def console(self) -> int:
        return self._int(self._k.GetConsoleWindow())


_api: Win32 | None = None


def read_focus() -> dict | None:
    """`focused_text_control` with the real calls; None if they fail."""
    global _api
    try:
        if _api is None:
            _api = User32()
        return focused_text_control(_api)
    except Exception:
        return None


def focused_brain(base: type, platform: str | None = None) -> type:
    """On Windows, `base` (the brain loop) with `client_focus` read from the
    app in front; elsewhere `base` itself. `platform`: sys.platform."""
    if (platform or sys.platform) != "win32":
        return base

    class WindowsFocusBrain(base):  # type: ignore[misc, valid-type]
        def client_focus(self) -> dict | None:
            """The focused classic text control of the app in front, read
            now. None while a terminal confirmation is open, while a line
            planned this turn may have moved focus, and until
            FOCUS_REPORT_LAG_S after one that ran."""
            if self._answering or self._client_stale or time.monotonic() < self._focus_moved_t + FOCUS_REPORT_LAG_S:
                return None
            return read_focus()

    return WindowsFocusBrain
