#!/usr/bin/env python
# AI Timeline importer for DaVinci Resolve.
#
# Paste a script (one beat per line) into the dialog this opens, and it:
#   1. POSTs the transcript to this project's Video Clipper server
#      (/api/clipsearch/timeline/auto), which matches each beat against the
#      labeled clip library and returns an FCPXML timeline.
#   2. Saves that FCPXML to a temp file and imports it straight into the
#      current Resolve project's Media Pool as a new timeline.
#
# No human review step — this is the one-shot path. For reviewing/editing
# matches before export, use the web UI at http://<server>/search/timeline.html
# instead; this script is for driving the same thing from inside Resolve.
#
# Install: drop this file into Resolve's Scripts/Edit folder so it shows up
# under Workspace > Scripts > Edit menu while a project is open:
#   Windows: %APPDATA%\Blackmagic Design\DaVinci Resolve\Support\Fusion\Scripts\Edit\
#   macOS:   ~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Edit/
#
# Only stdlib is used (urllib, tkinter) so it runs in Resolve's bundled
# Python without installing anything extra.

import json
import os
import tempfile
import urllib.request
import urllib.error

import tkinter as tk
from tkinter import messagebox, simpledialog

# ---- Fill these in once ----
SERVER_URL = "http://localhost:4800"  # this server's address (not FileBrowser's own port)
API_KEY = "PASTE-YOUR-scriptApiKey-HERE"  # from the server's Settings panel (admin) or data/server-config.json
FPS = 30
# -----------------------------


def get_resolve():
    # "resolve" is already injected into globals when run from Resolve's own
    # Scripts menu — only fall back to the DaVinciResolveScript module (which
    # needs RESOLVE_SCRIPT_API/RESOLVE_SCRIPT_LIB env vars set) when running
    # this file standalone for testing outside Resolve.
    try:
        return resolve  # noqa: F821
    except NameError:
        import DaVinciResolveScript as bmd
        return bmd.scriptapp("Resolve")


def call_timeline_auto(transcript, project_name):
    url = f"{SERVER_URL}/api/clipsearch/timeline/auto"
    body = json.dumps({"transcript": transcript, "fps": FPS, "projectName": project_name}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "x-api-key": API_KEY,
            # Cloudflare's bot protection (behind which this server sits, e.g.
            # filetransfer.savcrew.com) blocks urllib's default
            # "Python-urllib/3.x" User-Agent as a non-browser signature
            # (error 1010) — a browser-shaped one gets past it.
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                          "(KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            return resp.read()
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "ignore")
        try:
            detail = json.loads(detail).get("error", detail)
        except ValueError:
            pass
        raise RuntimeError(f"Server returned {e.code}: {detail}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"Could not reach {url}: {e.reason}") from e


def prompt_for_transcript():
    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)

    dialog = tk.Toplevel(root)
    dialog.title("AI Timeline — paste script")
    dialog.attributes("-topmost", True)
    tk.Label(dialog, text="One beat per line:").pack(anchor="w", padx=8, pady=(8, 0))
    text = tk.Text(dialog, width=70, height=18)
    text.pack(padx=8, pady=8)
    text.focus_set()

    result = {"value": None}

    def on_ok():
        result["value"] = text.get("1.0", "end").strip()
        dialog.destroy()

    def on_cancel():
        dialog.destroy()

    btn_row = tk.Frame(dialog)
    btn_row.pack(pady=(0, 8))
    tk.Button(btn_row, text="Generate & Import", command=on_ok).pack(side="left", padx=4)
    tk.Button(btn_row, text="Cancel", command=on_cancel).pack(side="left", padx=4)

    dialog.grab_set()
    root.wait_window(dialog)
    root.destroy()
    return result["value"]


def main():
    if API_KEY == "PASTE-YOUR-scriptApiKey-HERE":
        messagebox.showerror("AI Timeline", "Set API_KEY at the top of this script first — "
                                             "find it in the server's Settings panel or data/server-config.json.")
        return

    resolve = get_resolve()
    project_manager = resolve.GetProjectManager()
    project = project_manager.GetCurrentProject()
    if not project:
        messagebox.showerror("AI Timeline", "No project is open in Resolve.")
        return

    transcript = prompt_for_transcript()
    if not transcript:
        return

    try:
        xml_bytes = call_timeline_auto(transcript, project.GetName())
    except RuntimeError as e:
        messagebox.showerror("AI Timeline", str(e))
        return

    tmp_path = os.path.join(tempfile.gettempdir(), "ai-timeline.fcpxml")
    with open(tmp_path, "wb") as f:
        f.write(xml_bytes)

    media_pool = project.GetMediaPool()
    timeline = media_pool.ImportTimelineFromFile(tmp_path, {"timelineName": "AI Timeline"})
    if not timeline:
        messagebox.showerror(
            "AI Timeline",
            "Resolve rejected the FCPXML import. Common cause: the source clips' "
            "absolute paths in the FCPXML aren't reachable from this machine (different "
            "drive letter/mount than where the server runs).",
        )
        return

    messagebox.showinfo("AI Timeline", f"Imported timeline '{timeline.GetName()}' with "
                                        f"{timeline.GetTrackCount('video')} video track(s).")


if __name__ == "__main__":
    main()
