"""
Detect scene cuts in a video and print JSON segments to stdout.

Uses ffmpeg's native `scene` filter (C, multithreaded decode) instead of
decoding frames through Python/OpenCV — this is the same "let ffmpeg do the
heavy lifting" approach as footage_scan.py's frame grabs, and it's an order
of magnitude faster than a frame-by-frame Python loop for long recordings.

Usage: python detect_scenes.py <video_path> [--threshold 0.12] [--min-len 1.5]
Output: [{"start": 0.0, "end": 12.4}, ...]  (seconds)
"""
import sys
import json
import re
import subprocess
import argparse


def probe_duration(video_path: str) -> float:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", video_path],
        capture_output=True, text=True,
    )
    try:
        return float(r.stdout.strip())
    except ValueError:
        return 0.0


def detect(video_path: str, threshold: float, min_scene_len_sec: float, scale_width: int = 256):
    duration = probe_duration(video_path)

    # Downscale before diffing — the scene filter only needs rough luma
    # changes, so analyzing at ~256px wide is plenty and much cheaper to decode.
    vf = f"scale={scale_width}:-2,select='gt(scene,{threshold})',metadata=print:file=-"
    cmd = ["ffmpeg", "-i", video_path, "-an", "-sn", "-dn", "-vf", vf, "-f", "null", "-"]

    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)

    cut_points = []
    pending_pts = None
    time_re = re.compile(r"time=(\d+):(\d+):(\d+\.\d+)")
    pts_re = re.compile(r"pts_time:([\d.]+)")
    last_pct_reported = -1

    # stdout carries metadata-print lines (the detected cut timestamps);
    # stderr carries ffmpeg's normal periodic progress ("frame=.. time=..").
    import threading

    def read_stdout():
        nonlocal pending_pts
        for line in proc.stdout:
            m = pts_re.search(line)
            if m:
                pending_pts = float(m.group(1))
            elif "lavfi.scene_score" in line and pending_pts is not None:
                cut_points.append(pending_pts)
                pending_pts = None

    t = threading.Thread(target=read_stdout, daemon=True)
    t.start()

    for line in proc.stderr:
        m = time_re.search(line)
        if m and duration > 0:
            h, mi, s = m.groups()
            cur = int(h) * 3600 + int(mi) * 60 + float(s)
            pct = min(100.0, (cur / duration) * 100)
            pct_int = int(pct)
            if pct_int != last_pct_reported:
                last_pct_reported = pct_int
                print(f"PROGRESS {cur:.1f}/{duration:.1f} ({pct:.1f}%)", file=sys.stderr, flush=True)

    proc.wait()
    t.join(timeout=2)

    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg scene detection failed (exit {proc.returncode})")

    cut_points = sorted(set(round(c, 3) for c in cut_points))

    # Build segments from cut points, then merge any segment shorter than min_len
    # into its neighbor so quick flashes/false positives don't fragment the list.
    bounds = [0.0] + cut_points + ([round(duration, 3)] if duration else [])
    segments = []
    for start, end in zip(bounds[:-1], bounds[1:]):
        if end <= start:
            continue
        if segments and (start - segments[-1]["start"]) < min_scene_len_sec:
            segments[-1]["end"] = end
        else:
            segments.append({"start": round(start, 3), "end": round(end, 3)})

    if not segments:
        segments = [{"start": 0.0, "end": round(duration, 3)}]

    return segments


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("video_path")
    parser.add_argument("--threshold", type=float, default=0.12, help="ffmpeg scene-change sensitivity (0-1, lower = more cuts).")
    parser.add_argument("--min-len", type=float, default=1.5)
    parser.add_argument("--scale-width", type=int, default=256, help="Analysis width in px — lower is faster.")
    args = parser.parse_args()

    segments = detect(args.video_path, args.threshold, args.min_len, args.scale_width)
    print(json.dumps(segments))


if __name__ == "__main__":
    main()
