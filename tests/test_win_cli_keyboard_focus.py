"""The Windows CLI names the focused classic text control for the gate (#1260).

Without a focus source every spaced `type` asked "the focused element is
unknown". On Windows the CLI now reads the focused window of the app in front
and names it only when it is a plain classic Edit or RichEdit control. user32
is a fake here: the desktop is never read and nothing is typed or clicked.
"""

import ast
import asyncio
import inspect
import sys
import time

import pytest

from freefall import cli
from freefall.act import win_keyboard_focus
from freefall.act.win_keyboard_focus import (
    ES_MULTILINE,
    ES_PASSWORD,
    FOCUS_REPORT_LAG_S,
    GUI_INMENUMODE,
    GUI_INMOVESIZE,
    GUI_POPUPMENUMODE,
    GUI_SYSTEMMENUMODE,
    focused_brain,
    focused_text_control,
    keyboard_target,
)
from freefall.brain.loop import Brain
from freefall.commands import parse_line
from freefall.safety.gate import SafetyGate
from freefall.server import dispatch

from brain_host import as_brain_host
from test_brain import make

ME, NOTEPAD, OTHER, TERMINAL = 10, 20, 30, 40
UNKNOWN = "the focused element is unknown"


class FakeUser32:
    """Windows by handle: (thread, pid, root, class, caption, style, password char)."""

    def __init__(self, front=1, focus=2, console=0):
        self.front, self.console_hwnd = front, console
        self.windows = {
            1: (5, NOTEPAD, 1, "Notepad", "Untitled - Notepad", 0, 0),
            2: (5, NOTEPAD, 1, "Edit", "secret typed text", ES_MULTILINE, 0),
        }
        self.focused = {5: focus}
        self.captions_read: list[int] = []

    def add(self, hwnd, thread, pid, root, cls, caption="", style=0, pw=0):
        self.windows[hwnd] = (thread, pid, root, cls, caption, style, pw)

    def foreground(self):
        return self.front

    def thread_pid(self, hwnd):
        w = self.windows.get(hwnd)
        return (w[0], w[1]) if w else (0, 0)

    def focus_of(self, thread):
        return self.focused.get(thread, 0)

    def root(self, hwnd):
        return self.windows[hwnd][2]

    def class_name(self, hwnd):
        return self.windows[hwnd][3]

    def caption(self, hwnd):
        self.captions_read.append(hwnd)
        return self.windows[hwnd][4]

    def style(self, hwnd):
        return self.windows[hwnd][5]

    def password_char(self, hwnd):
        return self.windows[hwnd][6]

    def console(self):
        return self.console_hwnd


def focus(api):
    return focused_text_control(api, own_pid=ME)


def test_a_classic_edit_is_named_by_its_window_never_by_its_text():
    api = FakeUser32()
    assert focus(api) == {"role": "document", "title": "Untitled - Notepad"}
    assert api.captions_read == [1], "the edit's own text is never read"
    single = FakeUser32()
    single.windows[2] = (5, NOTEPAD, 1, "RichEdit20W", "", 0, 0)
    assert focus(single) == {"role": "field", "title": "Untitled - Notepad"}
    for cls in ("EDIT", "RichEditD2DPT", "RICHEDIT50W"):
        api.windows[2] = (5, NOTEPAD, 1, cls, "", ES_MULTILINE, 0)
        assert focus(api)["role"] == "document", cls


def test_a_dialog_names_its_caption_as_the_dialog():
    api = FakeUser32()
    api.windows[1] = (5, NOTEPAD, 1, "#32770", "Delete Report 12?", 0, 0)
    api.windows[2] = (5, NOTEPAD, 1, "Edit", "", 0, 0)
    assert focus(api) == {"role": "field", "title": "Delete Report 12?", "dialog": "Delete Report 12?"}


@pytest.mark.parametrize(
    "why, change",
    [
        ("a button", lambda a: a.add(2, 5, NOTEPAD, 1, "Button")),
        ("a browser page", lambda a: a.add(2, 5, NOTEPAD, 1, "Chrome_RenderWidgetHostHWND")),
        ("a XAML text box", lambda a: a.add(2, 5, NOTEPAD, 1, "Windows.UI.Input.InputSite.WindowClass")),
        ("a password style", lambda a: a.add(2, 5, NOTEPAD, 1, "Edit", style=ES_PASSWORD)),
        ("a password character", lambda a: a.add(2, 5, NOTEPAD, 1, "Edit", pw=ord("*"))),
        ("an edit that did not answer", lambda a: a.add(2, 5, NOTEPAD, 1, "Edit", pw=None)),
        ("focus in another app", lambda a: a.add(2, 5, OTHER, 1, "Edit")),
        ("focus under another window", lambda a: (a.add(3, 5, NOTEPAD, 3, "Notepad"), a.add(2, 5, NOTEPAD, 3, "Edit"))),
        ("no focus", lambda a: a.focused.update({5: 0})),
        ("no window in front", lambda a: setattr(a, "front", 0)),
        ("this process in front", lambda a: (a.add(1, 5, ME, 1, "Notepad"), a.add(2, 5, ME, 1, "Edit"))),
        ("the console in front", lambda a: setattr(a, "console_hwnd", 1)),
        (
            "a terminal in front",
            lambda a: (
                a.add(1, 5, TERMINAL, 1, "CASCADIA_HOSTING_WINDOW_CLASS", "PowerShell"),
                a.add(2, 5, TERMINAL, 1, "Windows.UI.Input.InputSite.WindowClass"),
            ),
        ),
    ],
)
def test_anything_else_is_not_named(why, change):
    api = FakeUser32()
    change(api)
    assert focus(api) is None, why


def test_a_failing_call_reads_as_unknown(monkeypatch):
    class Broken(FakeUser32):
        def class_name(self, hwnd):
            raise OSError("gone")

    monkeypatch.setattr(win_keyboard_focus, "_api", Broken())
    assert win_keyboard_focus.read_focus() is None


GUI_CARETBLINKING = 0x0001
MENUS = [
    ("the menu bar after Alt", GUI_INMENUMODE),
    ("a context menu", GUI_INMENUMODE | GUI_POPUPMENUMODE),
    ("the system menu", GUI_INMENUMODE | GUI_SYSTEMMENUMODE),
    ("a window being moved or sized", GUI_INMOVESIZE),
]


def test_keys_reach_the_focused_window_only_with_no_menu_open():
    assert keyboard_target(0, 2, 0) == 2
    assert keyboard_target(GUI_CARETBLINKING, 2, 0) == 2
    for why, flags in MENUS:
        assert keyboard_target(flags, 2, 0) == 0, why
        assert keyboard_target(flags, 2, 1) == 0, why
    assert keyboard_target(0, 2, 1) == 0, "a menu owner without a mode flag"


class FakeDlls:
    """user32 and kernel32 functions for the real User32 wrapper: a Notepad
    window with its multi-line Edit focused. Nothing on the desktop is read."""

    def __init__(self, flags=0, menu_owner=0):
        self.flags, self.menu_owner = flags, menu_owner

    def GetForegroundWindow(self):  # noqa: N802 - Win32 names
        return 1

    def GetWindowThreadProcessId(self, hwnd, pid):  # noqa: N802
        pid._obj.value = NOTEPAD
        return 5

    def GetGUIThreadInfo(self, thread, info):  # noqa: N802
        i = info._obj
        i.flags, i.hwndActive, i.hwndFocus, i.hwndMenuOwner = self.flags, 1, 2, self.menu_owner or None
        return thread == 5

    def GetAncestor(self, hwnd, how):  # noqa: N802
        return 1

    def GetClassNameW(self, hwnd, buf, n):  # noqa: N802
        buf.value = "Notepad" if hwnd == 1 else "Edit"
        return len(buf.value)

    def GetWindowTextW(self, hwnd, buf, n):  # noqa: N802
        buf.value = "Untitled - Notepad"
        return len(buf.value)

    def GetWindowLongW(self, hwnd, index):  # noqa: N802
        return ES_MULTILINE

    def SendMessageTimeoutW(self, hwnd, msg, wp, lp, flags, timeout, out):  # noqa: N802
        out._obj.value = 0
        return 1

    def GetConsoleWindow(self):  # noqa: N802
        return 0


def wrapper(dlls):
    api = win_keyboard_focus.User32()  # loads the DLLs and declares; calls nothing
    api._u = api._k = dlls
    return api


@pytest.mark.skipif(sys.platform != "win32", reason="the ctypes wrapper loads user32")
def test_the_wrapper_names_the_edit_only_with_no_menu_open(monkeypatch):
    api = wrapper(FakeDlls())
    assert focused_text_control(api, own_pid=ME) == {"role": "document", "title": "Untitled - Notepad"}
    assert verdict(windows_brain(monkeypatch, api), 'type "fix the typo"')[0].action == "allow"
    for why, flags in MENUS:
        api = wrapper(FakeDlls(flags=flags, menu_owner=1))
        assert focused_text_control(api, own_pid=ME) is None, why
        v, targets = verdict(windows_brain(monkeypatch, api), 'type "fix the typo"')
        assert (targets, v.action, v.reason) == ([], "confirm", UNKNOWN), why


def test_the_lag_matches_the_server():
    assert FOCUS_REPORT_LAG_S == dispatch.FOCUS_REPORT_LAG_S


def test_only_windows_gets_the_reader():
    assert focused_brain(Brain, platform="darwin") is Brain
    assert focused_brain(Brain, platform="linux") is Brain
    assert focused_brain(Brain, platform="win32") is not Brain
    assert issubclass(focused_brain(Brain, platform="win32"), Brain)


def test_the_cli_builds_its_brain_with_the_reader():
    tree = ast.parse(inspect.getsource(cli))
    calls = [
        n.value
        for n in ast.walk(tree)
        if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "brain" for t in n.targets)
    ]
    built = [c.func for c in calls if isinstance(c, ast.Call)]
    assert any(
        isinstance(f, ast.Call)
        and getattr(f.func, "id", None) == "focused_brain"
        and [getattr(a, "id", None) for a in f.args] == ["Brain"]
        for f in built
    ), "brain = focused_brain(Brain)(...)"


def windows_brain(monkeypatch, api, reader=True):
    as_brain_host(monkeypatch, "windows")
    brain, *_ = make(['done "x"\n'], platform="windows")
    if reader:
        brain.__class__ = focused_brain(Brain, platform="win32")
    monkeypatch.setattr(win_keyboard_focus, "_api", api)
    return brain


def verdict(brain, line):
    cmd = parse_line(line)
    plan = brain._plan(cmd)
    return asyncio.run(brain.gate.assess(cmd, targets=plan["targets"], held=plan["held"])), plan["targets"]


def test_spaced_typing_into_a_classic_edit_runs(monkeypatch):
    v, targets = verdict(windows_brain(monkeypatch, FakeUser32()), 'type "hello from Freefall"')
    assert targets == [{"role": "document", "title": "Untitled - Notepad"}]
    assert (v.action, v.reason) == ("allow", "")


def test_without_the_reader_it_asks_as_before(monkeypatch):
    v, targets = verdict(windows_brain(monkeypatch, FakeUser32(), reader=False), 'type "hello from Freefall"')
    assert (targets, v.action, v.reason) == ([], "confirm", UNKNOWN)


@pytest.mark.parametrize("platform", ["macos", "linux"])
def test_macos_and_linux_still_ask(monkeypatch, platform):
    as_brain_host(monkeypatch, platform)
    brain, *_ = make(['done "x"\n'], platform=platform)
    brain.__class__ = focused_brain(Brain, platform={"macos": "darwin", "linux": "linux"}[platform])
    monkeypatch.setattr(win_keyboard_focus, "_api", FakeUser32())
    v, targets = verdict(brain, 'type "hello from Freefall"')
    assert (targets, v.action, v.reason) == ([], "confirm", UNKNOWN)


def test_return_in_the_edit_still_asks(monkeypatch):
    brain = windows_brain(monkeypatch, FakeUser32())
    v, targets = verdict(brain, "press enter")
    assert targets and v.action == "confirm"
    assert v.reason == 'the focused element is document "Untitled - Notepad", where Return may send'
    # A typed line break asks by its own rule, whatever has focus.
    brain._client_stale = False
    v, _ = verdict(brain, r'type "hello\n"')
    assert v.action == "confirm"


def titled(caption, style=0):
    api = FakeUser32()
    api.windows[1] = (5, NOTEPAD, 1, "Notepad", caption, 0, 0)
    api.windows[2] = (5, NOTEPAD, 1, "Edit", "", style, 0)
    return api


@pytest.mark.parametrize(
    "caption",
    ["Address and search bar", "Search or enter address", "ADDRESS AND SEARCH BAR", "Address  and   search bar"],
)
def test_return_still_asks_in_a_window_titled_like_an_address_bar(monkeypatch, caption):
    # The title is the window's caption, not the edit's. It must not pass for
    # a browser address bar, whose Return the gate lets through.
    api = titled(caption)
    assert focus(api) is None
    v, targets = verdict(windows_brain(monkeypatch, api), "press enter")
    assert (targets, v.action, v.reason) == ([], "confirm", UNKNOWN)


@pytest.mark.parametrize(
    "caption, style, role",
    [("Address and search bar - Notepad", 0, "field"), ("Address and search bar", ES_MULTILINE, "document")],
)
def test_other_captions_with_those_words_are_still_named_and_return_asks(monkeypatch, caption, style, role):
    api = titled(caption, style)
    assert focus(api) == {"role": role, "title": caption}
    v, _ = verdict(windows_brain(monkeypatch, api), "press enter")
    assert (v.action, v.reason) == ("confirm", f'the focused element is {role} "{caption}", where Return may send')


@pytest.mark.parametrize(
    "why, change",
    [
        ("a button", lambda a: a.add(2, 5, NOTEPAD, 1, "Button", "OK")),
        ("a password edit", lambda a: a.add(2, 5, NOTEPAD, 1, "Edit", style=ES_PASSWORD)),
        ("another app", lambda a: a.add(2, 5, OTHER, 1, "Edit")),
        (
            "the terminal",
            lambda a: (
                a.add(1, 5, TERMINAL, 1, "ConsoleWindowClass", "Command Prompt"),
                a.add(2, 5, TERMINAL, 1, "ConsoleWindowClass", "Command Prompt"),
            ),
        ),
    ],
)
def test_other_focus_still_asks(monkeypatch, why, change):
    api = FakeUser32()
    change(api)
    v, targets = verdict(windows_brain(monkeypatch, api), 'type "hello from Freefall"')
    assert (targets, v.action, v.reason) == ([], "confirm", UNKNOWN), why


def test_stale_focus_still_asks(monkeypatch):
    # A line that may have moved focus ran just now: too soon to read it.
    brain = windows_brain(monkeypatch, FakeUser32())
    brain._note_focus_moved()
    v, targets = verdict(brain, 'type "hello from Freefall"')
    assert (targets, v.action, v.reason) == ([], "confirm", UNKNOWN)
    brain._focus_moved_t = time.monotonic() - FOCUS_REPORT_LAG_S - 0.1
    brain._client_stale = False  # the next turn: lines planned before have run
    assert verdict(brain, 'type "hello from Freefall"')[0].action == "allow"
    # A click planned earlier in this turn may move focus before the type runs.
    brain = windows_brain(monkeypatch, FakeUser32())
    verdict(brain, "click 10 10")
    v, targets = verdict(brain, 'type "hello from Freefall"')
    assert (targets, v.action, v.reason) == ([], "confirm", UNKNOWN)


def test_no_focus_is_read_while_a_confirmation_is_open(monkeypatch):
    brain = windows_brain(monkeypatch, FakeUser32())
    brain._answering = True
    assert brain.client_focus() is None


def test_unchanged_gate_floor_without_focus(monkeypatch):
    as_brain_host(monkeypatch, "windows")
    v = asyncio.run(SafetyGate(None, platform="windows").assess(parse_line('type "hello from Freefall"')))
    assert (v.action, v.reason) == ("confirm", UNKNOWN)
