# Run by the Podfile, see plugins/withIosPlugin.ts.
#
# react-native-mmkv keeps the settings in Documents, which NouTube shares with the Files app and
# with computers over USB. This moves them to Application Support, including existing data.

path = File.expand_path('../node_modules/react-native-mmkv/ios/HybridMMKVPlatformContext.swift', __dir__)
source = File.read(path)

unless source.include?('NouTube:')
  original = "    return basePath.path\n"
  raise "#{path} has changed, update scripts/patch-ios-mmkv.rb" unless source.scan(original).length == 1

  patched = source.sub(original) { <<~SWIFT.gsub(/^(?=.)/, '    ') }
    // NouTube: see scripts/patch-ios-mmkv.rb.
    let fileManager = FileManager.default
    guard let support = try? fileManager.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                             appropriateFor: nil, create: true) else {
      return basePath.path
    }
    let privatePath = support.appendingPathComponent("mmkv", conformingTo: .directory)
    if !fileManager.fileExists(atPath: privatePath.path), fileManager.fileExists(atPath: basePath.path) {
      do {
        try fileManager.moveItem(at: basePath, to: privatePath)
      } catch {
        // Keep using the old location rather than starting over with empty settings.
        return basePath.path
      }
    }
    return privatePath.path
  SWIFT
  # Replace the file instead of writing into it, it may be a hard link into bun's cache.
  File.delete(path)
  File.write(path, patched)
end
