# iOS yt-dlp

iOS builds bundle CPython, yt-dlp, its JS challenge solver (yt-dlp-ejs), and CA certificates by default. Before `pod install` or building iOS locally, fetch the vendored runtime, and again whenever the versions in `scripts/prepare-ios-ytdlp.sh` change:

```sh
bash scripts/prepare-ios-ytdlp.sh
bun run bundle
npx expo prebuild --platform ios --no-install
(cd ios && pod install)
npx expo run:ios --configuration Release
```

Use the download button on a YouTube watch page, or open Tools and paste a video URL. Pick one of the listed qualities, up to 1080p. 360p is an MP4 already; the others are HLS streams, which `NouTsRemuxer.swift` repackages as MP4 without re-encoding. Finished videos are in the Files app under On My iPad (or iPhone) > NouTube; **Share** opens the share sheet. Test only with media you have permission to download from the source.

YouTube's JS challenges are solved in the system JavaScriptCore. A YouTube player change can break the solver; fix it by updating yt-dlp and yt-dlp-ejs together in `scripts/prepare-ios-ytdlp.sh`.

It has no cookies, FFmpeg, or yt-dlp self-update. Videos that do not allow embedding are limited to 360p.
