"""MP4 downloads from YouTube, with no external programs or downloaded Python code."""

import copy
import json
import re
import time
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from yt_dlp import YoutubeDL
from yt_dlp.extractor.youtube.jsc._builtin.ejs import EJSBaseJCP
from yt_dlp.extractor.youtube.jsc.provider import (
    JsChallengeProviderError,
    register_preference,
    register_provider,
)
from yt_dlp.extractor.youtube.pot._provider import BuiltinIEContentProvider
from yt_dlp.globals import plugin_dirs
from yt_dlp.utils import DownloadCancelled, DownloadError, sanitize_filename

plugin_dirs.value = []

# Evaluates a script and returns what it logged. The app always passes the same function.
_run_js = None


@register_provider
class NouJavaScriptCoreJCP(EJSBaseJCP, BuiltinIEContentProvider):
    """Solves YouTube's JS challenges in the system JavaScriptCore; iOS can't spawn node or deno."""

    PROVIDER_NAME = "javascriptcore"
    JS_RUNTIME_NAME = "javascriptcore"

    def is_available(self, /):
        return _run_js is not None and self._available

    def _run_js_runtime(self, stdin, /):
        try:
            return _run_js(stdin)
        except RuntimeError as error:
            raise JsChallengeProviderError(f"JavaScriptCore: {error}") from error


@register_preference(NouJavaScriptCoreJCP)
def _prefer_javascriptcore(provider, requests):
    return 1000


def _unused_path(root, title):
    # File names are limited to 255 bytes, which non-Latin titles reach early.
    name = sanitize_filename(title).encode()[:200].decode(errors="ignore").strip(" .") or "Video"
    path = root / f"{name}.mp4"
    count = 2
    while path.exists():
        path = root / f"{name} ({count}).mp4"
        count += 1
    return path


def _check_url(url):
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.hostname not in {
        "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be",
    } or parsed.username is not None or parsed.password is not None or parsed.port not in (None, 443):
        raise ValueError("Enter a YouTube video URL over HTTPS.")


def _options(proxy, **options):
    options = {
        "noplaylist": True,
        "allowed_extractors": ["youtube"],
        "postprocessors": [],
        "cachedir": False,
        "socket_timeout": 20,
        "retries": 2,
        "fragment_retries": 3,
        # A missing piece should fail the download rather than leave a gap in the video.
        "skip_unavailable_fragments": False,
        "quiet": True,
        "noprogress": True,
        "fixup": "never",
        "js_runtimes": {},
        "remote_components": set(),
        # Other clients' streams are refused with HTTP 403 or missing. mweb has a 360p MP4, and
        # web_embedded adds HLS up to 1080p for the videos that can be embedded.
        "extractor_args": {"youtube": {"player_client": ["mweb", "web_embedded"]}},
        **options,
    }
    if proxy:
        options["proxy"] = proxy
    return options


# The last video looked up, so that downloading it doesn't have to solve the challenges again.
# YouTube's stream URLs work for about six hours, on the connection they were requested from.
_last_info = None
_INFO_LIFETIME = 3600


def _extract(url, proxy):
    global _last_info
    with YoutubeDL(_options(proxy)) as ydl:
        info = ydl.sanitize_info(ydl.extract_info(url, download=False))
    _last_info = ((url, proxy), time.monotonic(), info)
    return info


def _cached_info(url, proxy):
    cached = _last_info
    if cached and cached[0] == (url, proxy) and time.monotonic() - cached[1] < _INFO_LIFETIME:
        return cached[2]
    return None


_LADDER = (144, 240, 360, 480, 720, 1080)


def _quality(fmt):
    """What YouTube calls the resolution: 1080 for 1920x804 as well as for 1080x1920."""
    short, long = sorted((fmt.get("width") or 0, fmt.get("height") or 0))
    size = max(short, round(long * 9 / 16))
    return min(_LADDER, key=lambda step: abs(step - size))


def _formats(info):
    """The best stream of each quality, highest first. All have H.264 video and AAC audio."""
    best = {}
    for fmt in info.get("formats") or []:
        if not (fmt.get("vcodec") or "").startswith("avc1") or not (fmt.get("acodec") or "").startswith("mp4a"):
            continue
        is_file = fmt.get("protocol") == "https"
        if not is_file and fmt.get("protocol") != "m3u8_native":
            continue
        # yt-dlp hands running livestreams to FFmpeg, which iOS doesn't have.
        if not is_file and info.get("is_live"):
            continue
        # Prefer a plain MP4, which is also smaller, then the original language over dubs.
        rank = (is_file, fmt.get("language_preference") or 0, fmt.get("tbr") or 0)
        quality = _quality(fmt)
        if quality not in best or rank > best[quality][0]:
            best[quality] = (rank, fmt)
    return {quality: best[quality][1] for quality in sorted(best, reverse=True)}


def list_formats(url, proxy=None, run_js=None):
    global _run_js
    _run_js = run_js
    _check_url(url)
    info = _extract(url, proxy)
    formats = []
    for quality, fmt in _formats(info).items():
        details = ["MP4", f"{fmt.get('width')}×{fmt.get('height')}"]
        # The bitrate of an HLS stream is its peak, which is no basis for a size.
        size = fmt.get("filesize") or fmt.get("filesize_approx")
        if size and fmt.get("protocol") == "https":
            details.append(f"~{max(1, round(size / 1024 / 1024))} MB")
        formats.append({
            "formatId": f"{quality}p",
            "label": f"{quality}p{'60' if (fmt.get('fps') or 0) > 30 else ''}",
            "description": " · ".join(details),
            "advanced": quality < 360,
        })
    if formats and all(fmt["advanced"] for fmt in formats):
        for fmt in formats:
            fmt["advanced"] = False
    if not formats:
        raise RuntimeError("Requested format is not available")
    return json.dumps({"title": info.get("title") or "", "formats": formats})


def _fetch(info, format_id, temp_path, proxy, hook):
    """Downloads one format and returns whether it's an MPEG-TS file."""
    formats = _formats(info)
    fmt = formats.get(int(format_id.removesuffix("p")))
    if not fmt:
        raise RuntimeError("Requested format is not available")
    options = _options(
        proxy,
        format=fmt["format_id"],
        outtmpl=str(temp_path).replace("%", "%%"),
        progress_hooks=[hook],
    )
    with YoutubeDL(options) as ydl:
        ydl.process_ie_result(copy.deepcopy(info), download=True)
    if not temp_path.is_file():
        raise RuntimeError("yt-dlp didn't produce a file.")
    return fmt.get("protocol") != "https"


def download(url, format_id, directory, proxy=None, run_js=None, on_progress=None, remux=None):
    """Returns the path of the saved MP4. on_progress returns False to cancel."""
    global _run_js
    _run_js = run_js
    _check_url(url)

    def report(percent, line):
        if on_progress and on_progress(percent, line) is False:
            raise DownloadCancelled("Cancelled")

    def hook(status):
        state = status.get("status")
        if state == "downloading":
            # The size of a stream is a guess that starts out far too low, so count its pieces.
            done, total = status.get("fragment_index"), status.get("fragment_count")
            if not total:
                done, total = status.get("downloaded_bytes"), status.get("total_bytes")
            pct = (done or 0) * 100.0 / total if total else 0.0
            speed = (status.get("_speed_str") or "").strip()
            line = f"{pct:.1f}% {speed}".strip()
            report(min(99.0, max(0.0, pct)), line)
        elif state == "finished":
            report(100.0, "")

    root = Path(directory)
    prefix = f".nou-{uuid4().hex}"
    temp_path = root / f"{prefix}.tmp"
    mp4_path = root / f"{prefix}.mp4"

    def remove_temp_files():
        for path in root.glob(f"{prefix}*"):
            path.unlink(missing_ok=True)

    try:
        report(0.0, "")
        info = _cached_info(url, proxy)
        is_cached = info is not None
        if not is_cached:
            info = _extract(url, proxy)
            report(0.0, "")
        try:
            is_stream = _fetch(info, format_id, temp_path, proxy, hook)
        except DownloadError as error:
            # Stream URLs expire, and are tied to the network they were requested from. Starting
            # over doesn't help with other errors, such as a full disk.
            if not is_cached or not re.search(r"HTTP Error (403|404|410)", str(error)):
                raise
            info = _extract(url, proxy)
            report(0.0, "")
            # yt-dlp would resume the partial file, but this may be a different stream.
            remove_temp_files()
            is_stream = _fetch(info, format_id, temp_path, proxy, hook)
        if is_stream:
            remux(str(temp_path), str(mp4_path))
        else:
            temp_path.rename(mp4_path)
        report(100.0, "")
        file_path = _unused_path(root, info.get("title") or "Video")
        mp4_path.rename(file_path)
        return str(file_path)
    finally:
        remove_temp_files()
