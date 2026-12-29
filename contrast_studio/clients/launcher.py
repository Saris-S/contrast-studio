"""Contrast Studio process entry points. The desktop shell owns its private HTTP worker."""
import argparse
import ctypes
import os
from pathlib import Path
import secrets
import sys
import threading
import webbrowser


def monitor_parent(parent, server):
    if sys.platform == "win32":
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        kernel.OpenProcess.restype = ctypes.c_void_p
        kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        kernel.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = kernel.OpenProcess(0x00100000, False, parent)
        if handle:
            try:
                kernel.WaitForSingleObject(handle, 0xFFFFFFFF)
            finally:
                kernel.CloseHandle(handle)
    else:
        import time
        while os.getppid() == parent:
            time.sleep(2)
    server.shutdown()


def serve(argv):
    from contrast_studio.clients import studio
    from contrast_studio.workspace import settings
    if argv and argv[0] == "serve":
        argv = argv[1:]
    parser = argparse.ArgumentParser(description="Run the local Contrast Studio editor")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--parent", type=int)
    parser.add_argument("--open", action="store_true")
    parser.add_argument("--desktop", action="store_true")
    args = parser.parse_args(argv)
    with studio.StudioServer(("127.0.0.1", args.port), studio.Handler) as server:
        server.desktop = args.desktop
        server.secret = secrets.token_urlsafe(32)
        settings.initialize()
        address = f"http://127.0.0.1:{server.server_port}/"
        address += "?open=" + server.secret
        print(address, flush=True)
        if args.open:
            webbrowser.open(address)
        if args.parent:
            threading.Thread(target=monitor_parent, args=(args.parent, server), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def choose(kind, title):
    import json
    from tkinter import Tk, filedialog
    root = Tk()
    root.withdraw()
    try:
        root.attributes("-topmost", True)
        if kind == "folder":
            result = filedialog.askdirectory(parent=root, title=title, mustexist=True)
        elif kind == "archive":
            result = filedialog.askopenfilename(parent=root, title=title, filetypes=[("Contrast Studio", "*.contrast")])
        else:
            result = filedialog.askopenfilenames(parent=root, title=title,
                filetypes=[("Video", "*.mp4 *.mov *.mkv *.webm *.avi *.m4v")])
        print(json.dumps(result, ensure_ascii=True))
    finally:
        root.destroy()


def main():
    if len(sys.argv) > 1:
        action = sys.argv[1]
        if action == "serve":
            return serve(sys.argv[2:])
        if action == "choose":
            return choose(sys.argv[2], sys.argv[3])
        if action == "mcp":
            from contrast_studio.clients.agent import run
            return run(sys.argv[2:])
    from contrast_studio.commands import workflow
    return workflow.main()
