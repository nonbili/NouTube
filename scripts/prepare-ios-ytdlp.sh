#!/bin/bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
vendor="$root/modules/nou-tube-view/ios/vendor"
mkdir -p "$vendor"
stage=$(mktemp -d "$vendor/.prepare.XXXXXX")
trap 'rm -rf "$stage"' EXIT

fetch() {
  curl --fail --silent --show-error --location --retry 2 "$1" -o "$stage/$2"
  printf '%s  %s\n' "$3" "$stage/$2" | shasum -a 256 -c -
}

fetch https://github.com/beeware/Python-Apple-support/releases/download/3.13-b18/Python-3.13-iOS-support.b18.tar.gz python.tar.gz d06acf2a9c7964a8689566353a0e707402eff822037de5e29ba0e16040f7047d
fetch https://files.pythonhosted.org/packages/c8/b0/648ddb4e9c0a03af66f85e363f8034def1ca281c48e73118238e00676299/yt_dlp-2026.12.12-py3-none-any.whl yt-dlp.whl 76b13e5485f34841bf10807be1103bb9d8e0551c0aef9aedbfd0e8eb69d9d974
# Must match the solver version yt-dlp pins in extractor/youtube/jsc/_builtin/vendor/_info.py.
fetch https://files.pythonhosted.org/packages/96/5b/283da7401a1450e3da44781dc95c6877ffb66769094e4cccf2a3f5443a66/yt_dlp_ejs-0.9.0-py3-none-any.whl yt-dlp-ejs.whl 26645e3c6ef8cf9fe1ecd99fbbc56c4e2571ee00d0e405bf042b8ceeed55659b
fetch https://files.pythonhosted.org/packages/32/d1/a3652fe2c19134d0d15922177821d863cbd7e842d53a21bbe7e8e3a1b5ac/certifi-2026.10.23-py3-none-any.whl certifi.whl e9b54de76e530bb6cf0ccd036787103acb58fd42ba930ea8bf948ddbaa2f61d1

tar -xzf "$stage/python.tar.gz" -C "$stage" Python.xcframework
# BeeWare marks each extension-module framework as an app (APPL), which makes
# altool mistake e.g. _socket.framework for the app on TestFlight upload.
plutil -replace CFBundlePackageType -string FMWK "$stage/Python.xcframework/build/iOS-dylib-Info-template.plist"
unzip -q "$stage/yt-dlp.whl" -d "$stage/app_packages"
unzip -q "$stage/yt-dlp-ejs.whl" -d "$stage/app_packages"
unzip -q "$stage/certifi.whl" -d "$stage/app_packages"
# Wheels give every file the same timestamp, so compare contents or same-size updates are missed.
rsync -a --checksum --delete "$stage/Python.xcframework/" "$vendor/Python.xcframework/"
rsync -a --checksum --delete "$stage/app_packages/" "$vendor/app_packages/"
