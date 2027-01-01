import AVFoundation

/// Repackages the MPEG-TS files of YouTube's HLS streams (one H.264 and one AAC
/// track) as MP4 without re-encoding. AVFoundation writes MP4 but can't read a
/// local TS file, so the demuxing is done here.
final class NouTsRemuxer {
  struct Failure: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
  }

  private static let packetSize = 188
  private static let clock: CMTimeScale = 90_000

  private struct Frame {
    var data: Data
    var pts: Int64
    var dts: Int64
    var isKey: Bool
    var format: CMVideoFormatDescription?
  }

  /// An elementary stream's packet being put together from TS packets.
  private struct Pes {
    var data = Data()
    var isStarted = false
  }

  private final class Track {
    let input: AVAssetWriterInput
    var queue: [CMSampleBuffer] = []
    var head = 0
    var pending: Int { queue.count - head }
    init(_ input: AVAssetWriterInput) { self.input = input }

    func drain() throws {
      while head < queue.count, input.isReadyForMoreMediaData {
        guard input.append(queue[head]) else { throw Failure("Couldn't write the MP4 file.") }
        head += 1
      }
      if head > 256 {
        queue.removeFirst(head)
        head = 0
      }
    }
  }

  private let source: URL
  private let destination: URL
  private let isCancelled: () -> Bool

  private var pmtPid = -1
  private var videoPid = -1
  private var audioPid = -1
  private var videoPes = Pes()
  private var audioPes = Pes()
  private var lastTimestamp: Int64?

  private var sps: Data?
  private var pps: Data?
  private var videoFormat: CMVideoFormatDescription?
  private var heldFrame: Frame?
  private var lastDuration: Int64 = 3000

  private var adts = Data()
  private var audioFormat: CMAudioFormatDescription?
  private var sampleRate = 0
  private var audioStart: Int64 = 0
  private var audioSamples: Int64 = 0

  private var writer: AVAssetWriter?
  private var video: Track?
  private var audio: Track?
  private var earlyVideo: [CMSampleBuffer] = []
  private var earlyAudio: [CMSampleBuffer] = []

  private init(source: URL, destination: URL, isCancelled: @escaping () -> Bool) {
    self.source = source
    self.destination = destination
    self.isCancelled = isCancelled
  }

  /// Blocks until the file is written. Don't call on the main thread.
  static func remux(from source: URL, to destination: URL, isCancelled: @escaping () -> Bool) throws {
    let remuxer = NouTsRemuxer(source: source, destination: destination, isCancelled: isCancelled)
    do {
      try remuxer.run()
    } catch {
      remuxer.writer?.cancelWriting()
      try? FileManager.default.removeItem(at: destination)
      throw error
    }
  }

  private func run() throws {
    let file = try FileHandle(forReadingFrom: source)
    defer { try? file.close() }
    while true {
      if isCancelled() { throw Failure("Cancelled") }
      let isAtEnd = try autoreleasepool { () -> Bool in
        guard let chunk = try file.read(upToCount: Self.packetSize * 8192), !chunk.isEmpty else { return true }
        try chunk.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
          var offset = 0
          while offset + Self.packetSize <= bytes.count {
            try readPacket(UnsafeRawBufferPointer(rebasing: bytes[offset..<(offset + Self.packetSize)]))
            offset += Self.packetSize
          }
        }
        try write()
        return false
      }
      if isAtEnd { break }
    }
    try finishVideoPes()
    try finishAudioPes()
    if let frame = heldFrame { try addVideo(frame, duration: lastDuration) }
    heldFrame = nil
    try finish()
  }

  // MARK: Transport stream

  private func readPacket(_ packet: UnsafeRawBufferPointer) throws {
    guard packet[0] == 0x47 else { throw Failure("The downloaded stream is damaged.") }
    let isStart = packet[1] & 0x40 != 0
    let pid = Int(packet[1] & 0x1f) << 8 | Int(packet[2])
    let control = packet[3] >> 4 & 3
    guard control & 1 != 0 else { return }
    let start = control == 3 ? 5 + Int(packet[4]) : 4
    guard start < packet.count else { return }
    let payload = UnsafeRawBufferPointer(rebasing: packet[start...])

    switch pid {
    case 0:
      if isStart { readPat(payload) }
    case pmtPid:
      if isStart { readPmt(payload) }
    case videoPid:
      if isStart {
        try finishVideoPes()
        videoPes.isStarted = true
      }
      if videoPes.isStarted { videoPes.data.append(contentsOf: payload) }
    case audioPid:
      if isStart {
        try finishAudioPes()
        audioPes.isStarted = true
      }
      if audioPes.isStarted { audioPes.data.append(contentsOf: payload) }
    default:
      break
    }
  }

  /// The bytes of a table section, without its CRC.
  private func section(_ payload: UnsafeRawBufferPointer) -> UnsafeRawBufferPointer? {
    let start = 1 + Int(payload[0])
    guard start + 3 <= payload.count else { return nil }
    let end = start + 3 + (Int(payload[start + 1] & 0x0f) << 8 | Int(payload[start + 2])) - 4
    guard end > start, end <= payload.count else { return nil }
    return UnsafeRawBufferPointer(rebasing: payload[start..<end])
  }

  private func readPat(_ payload: UnsafeRawBufferPointer) {
    guard let table = section(payload) else { return }
    var i = 8
    while i + 4 <= table.count {
      if table[i] != 0 || table[i + 1] != 0 {
        pmtPid = Int(table[i + 2] & 0x1f) << 8 | Int(table[i + 3])
        return
      }
      i += 4
    }
  }

  private func readPmt(_ payload: UnsafeRawBufferPointer) {
    guard let table = section(payload), table.count >= 12 else { return }
    var i = 12 + (Int(table[10] & 0x0f) << 8 | Int(table[11]))
    while i + 5 <= table.count {
      let pid = Int(table[i + 1] & 0x1f) << 8 | Int(table[i + 2])
      switch table[i] {
      case 0x1b: videoPid = pid
      case 0x0f: audioPid = pid
      default: break
      }
      i += 5 + (Int(table[i + 3] & 0x0f) << 8 | Int(table[i + 4]))
    }
  }

  /// Timestamps are 33 bits long and start over after 26.5 hours.
  private func unwrap(_ value: Int64) -> Int64 {
    guard let last = lastTimestamp else {
      lastTimestamp = value
      return value
    }
    let period: Int64 = 1 << 33
    let turns = Int64((Double(last - value) / Double(period)).rounded())
    let result = value + turns * period
    lastTimestamp = result
    return result
  }

  private func parsePes(_ pes: Data) -> (payload: Data, pts: Int64, dts: Int64)? {
    pes.withUnsafeBytes { (b: UnsafeRawBufferPointer) in
      guard b.count >= 9, b[0] == 0, b[1] == 0, b[2] == 1 else { return nil }
      let start = 9 + Int(b[8])
      guard start <= b.count, b[7] & 0x80 != 0, b.count >= 14 else { return nil }
      func timestamp(_ i: Int) -> Int64 {
        Int64(b[i] >> 1 & 7) << 30 | Int64(b[i + 1]) << 22 | Int64(b[i + 2] >> 1) << 15
          | Int64(b[i + 3]) << 7 | Int64(b[i + 4] >> 1)
      }
      let pts = unwrap(timestamp(9))
      let dts = b[7] & 0x40 != 0 && b.count >= 19 ? unwrap(timestamp(14)) : pts
      return (Data(b[start...]), pts, dts)
    }
  }

  // MARK: Video

  private func finishVideoPes() throws {
    defer { videoPes = Pes() }
    guard videoPes.isStarted, let (stream, pts, dts) = parsePes(videoPes.data) else { return }

    var frame = Frame(data: Data(capacity: stream.count + 16), pts: pts, dts: dts, isKey: false)
    stream.withUnsafeBytes { (b: UnsafeRawBufferPointer) in
      for range in Self.nalUnits(b) {
        let nal = UnsafeRawBufferPointer(rebasing: b[range])
        switch nal[0] & 0x1f {
        case 7: updateParameterSet(&sps, Data(nal))
        case 8: updateParameterSet(&pps, Data(nal))
        case 9, 12: break // Access unit delimiter and filler, which MP4 doesn't use.
        case let type:
          if type == 5 { frame.isKey = true }
          withUnsafeBytes(of: UInt32(nal.count).bigEndian) { frame.data.append(contentsOf: $0) }
          frame.data.append(contentsOf: nal)
        }
      }
    }
    guard !frame.data.isEmpty else { return }
    // Kept with the frame, which is added only after the next one may have changed the parameter sets.
    frame.format = try makeVideoFormat()

    if let held = heldFrame {
      let duration = frame.dts - held.dts
      if duration > 0 { lastDuration = duration }
      try addVideo(held, duration: lastDuration)
    }
    heldFrame = frame
  }

  private func updateParameterSet(_ current: inout Data?, _ value: Data) {
    if current != value {
      current = value
      videoFormat = nil
    }
  }

  /// Ranges between Annex B start codes.
  private static func nalUnits(_ b: UnsafeRawBufferPointer) -> [Range<Int>] {
    var units: [Range<Int>] = []
    var start = -1
    var i = 0
    func close(_ end: Int) {
      guard start >= 0 else { return }
      var end = end
      while end > start, b[end - 1] == 0 { end -= 1 }
      if end > start { units.append(start..<end) }
    }
    while i + 2 < b.count {
      if b[i + 2] > 1 {
        i += 3
      } else if b[i] == 0, b[i + 1] == 0, b[i + 2] == 1 {
        close(i)
        start = i + 3
        i += 3
      } else {
        i += 1
      }
    }
    close(b.count)
    return units
  }

  private func makeVideoFormat() throws -> CMVideoFormatDescription? {
    if let videoFormat { return videoFormat }
    guard let sps, let pps else { return nil }
    let status = sps.withUnsafeBytes { s in
      pps.withUnsafeBytes { p in
        CMVideoFormatDescriptionCreateFromH264ParameterSets(
          allocator: nil, parameterSetCount: 2,
          parameterSetPointers: [s.bindMemory(to: UInt8.self).baseAddress!, p.bindMemory(to: UInt8.self).baseAddress!],
          parameterSetSizes: [s.count, p.count], nalUnitHeaderLength: 4, formatDescriptionOut: &videoFormat
        )
      }
    }
    guard status == noErr else { throw Failure("Unsupported video format.") }
    return videoFormat
  }

  private func addVideo(_ frame: Frame, duration: Int64) throws {
    // Nothing before the first key frame can be decoded.
    guard let format = frame.format, frame.isKey || video != nil || !earlyVideo.isEmpty else { return }
    let timing = CMSampleTimingInfo(
      duration: CMTime(value: duration, timescale: Self.clock),
      presentationTimeStamp: CMTime(value: frame.pts, timescale: Self.clock),
      decodeTimeStamp: CMTime(value: frame.dts, timescale: Self.clock)
    )
    let sample = try Self.sampleBuffer(frame.data, format: format, timing: timing)
    if !frame.isKey, let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true) {
      let values = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
      CFDictionarySetValue(values, Unmanaged.passUnretained(kCMSampleAttachmentKey_NotSync).toOpaque(),
                           Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
    }
    if let video { video.queue.append(sample) } else { earlyVideo.append(sample) }
  }

  // MARK: Audio

  private func finishAudioPes() throws {
    defer { audioPes = Pes() }
    guard audioPes.isStarted, let (stream, pts, _) = parsePes(audioPes.data) else { return }

    // Frames may continue from the previous packet, the timestamp is of the first new one.
    if sampleRate == 0 {
      audioStart = pts
    } else if adts.isEmpty {
      let expected = audioStart + audioSamples * Int64(Self.clock) / Int64(sampleRate)
      // Counting samples avoids rounding errors, but follow real gaps.
      if abs(pts - expected) > Int64(Self.clock) / 20 {
        audioStart = pts
        audioSamples = 0
      }
    }
    adts.append(stream)

    let bytes = [UInt8](adts)
    var i = 0
    while i + 7 <= bytes.count {
      guard bytes[i] == 0xff, bytes[i + 1] & 0xf6 == 0xf0 else {
        i += 1
        continue
      }
      let length = Int(bytes[i + 3] & 3) << 11 | Int(bytes[i + 4]) << 3 | Int(bytes[i + 5] >> 5)
      let header = bytes[i + 1] & 1 == 0 ? 9 : 7
      guard length > header else {
        i += 1
        continue
      }
      guard i + length <= bytes.count else { break }
      try addAudio(Data(bytes[(i + header)..<(i + length)]), header: Array(bytes[i..<(i + 7)]))
      i += length
    }
    adts = Data(bytes[i...])
  }

  private func addAudio(_ data: Data, header: [UInt8]) throws {
    if audioFormat == nil {
      let rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]
      let objectType = (header[2] >> 6) + 1
      let rateIndex = header[2] >> 2 & 0x0f
      let channels = (header[2] & 1) << 2 | header[3] >> 6
      guard Int(rateIndex) < rates.count, channels > 0 else { throw Failure("Unsupported audio format.") }
      sampleRate = rates[Int(rateIndex)]
      var description = AudioStreamBasicDescription(
        mSampleRate: Float64(sampleRate), mFormatID: kAudioFormatMPEG4AAC, mFormatFlags: 0, mBytesPerPacket: 0,
        mFramesPerPacket: 1024, mBytesPerFrame: 0, mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 0, mReserved: 0
      )
      var config: [UInt8] = [objectType << 3 | rateIndex >> 1, (rateIndex & 1) << 7 | channels << 3]
      // YouTube's lowest qualities have HE-AAC, whose ADTS header only tells the halved rate of the AAC-LC core.
      // Without this extension (sync word, SBR, full rate) the upper half of the spectrum isn't decoded.
      // It does no harm to plain AAC-LC.
      if objectType == 2, let fullRateIndex = rates.firstIndex(of: sampleRate * 2), sampleRate <= 24000 {
        config += [0x56, 0xe5, 0x80 | UInt8(fullRateIndex) << 3]
      }
      let configSize = UInt8(config.count)
      // CoreAudio takes the AudioSpecificConfig wrapped in an MPEG-4 ES descriptor.
      let cookie: [UInt8] = [0x03, 0x80, 0x80, 0x80, 32 + configSize, 0, 0, 0]
        + [0x04, 0x80, 0x80, 0x80, 18 + configSize, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
        + [0x05, 0x80, 0x80, 0x80, configSize] + config
        + [0x06, 0x80, 0x80, 0x80, 1, 2]
      let status = CMAudioFormatDescriptionCreate(
        allocator: nil, asbd: &description, layoutSize: 0, layout: nil, magicCookieSize: cookie.count,
        magicCookie: cookie, extensions: nil, formatDescriptionOut: &audioFormat
      )
      guard status == noErr else { throw Failure("Unsupported audio format.") }
    }
    let start = CMTimeAdd(CMTime(value: audioStart, timescale: Self.clock),
                          CMTime(value: audioSamples, timescale: CMTimeScale(sampleRate)))
    let timing = CMSampleTimingInfo(duration: CMTime(value: 1024, timescale: CMTimeScale(sampleRate)),
                                    presentationTimeStamp: start, decodeTimeStamp: .invalid)
    audioSamples += 1024
    let sample = try Self.sampleBuffer(data, format: audioFormat!, timing: timing)
    if let audio { audio.queue.append(sample) } else { earlyAudio.append(sample) }
  }

  // MARK: MP4

  private static func sampleBuffer(_ data: Data, format: CMFormatDescription,
                                   timing: CMSampleTimingInfo) throws -> CMSampleBuffer {
    var block: CMBlockBuffer?
    var status = CMBlockBufferCreateWithMemoryBlock(
      allocator: nil, memoryBlock: nil, blockLength: data.count, blockAllocator: nil, customBlockSource: nil,
      offsetToData: 0, dataLength: data.count, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block
    )
    guard status == noErr, let block else { throw Failure("Out of memory.") }
    status = data.withUnsafeBytes {
      CMBlockBufferReplaceDataBytes(with: $0.baseAddress!, blockBuffer: block, offsetIntoDestination: 0,
                                    dataLength: data.count)
    }
    var sample: CMSampleBuffer?
    var timing = timing
    var size = data.count
    if status == noErr {
      status = CMSampleBufferCreateReady(
        allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 1,
        sampleTimingArray: &timing, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample
      )
    }
    guard status == noErr, let sample else { throw Failure("Couldn't read the downloaded stream.") }
    return sample
  }

  private func startWriter() throws {
    guard let videoFormat = try makeVideoFormat(), let firstVideo = earlyVideo.first else {
      throw Failure("The downloaded stream has no video.")
    }
    let writer = try AVAssetWriter(outputURL: destination, fileType: .mp4)
    let videoInput = AVAssetWriterInput(mediaType: .video, outputSettings: nil, sourceFormatHint: videoFormat)
    videoInput.mediaTimeScale = Self.clock
    writer.add(videoInput)
    let video = Track(videoInput)
    video.queue = earlyVideo
    var start = earlyVideo.map(CMSampleBufferGetPresentationTimeStamp).min() ?? CMSampleBufferGetPresentationTimeStamp(firstVideo)
    if let audioFormat, let firstAudio = earlyAudio.first {
      let audioInput = AVAssetWriterInput(mediaType: .audio, outputSettings: nil, sourceFormatHint: audioFormat)
      writer.add(audioInput)
      let audio = Track(audioInput)
      audio.queue = earlyAudio
      self.audio = audio
      start = CMTimeMinimum(start, CMSampleBufferGetPresentationTimeStamp(firstAudio))
    }
    guard writer.startWriting() else { throw writer.error ?? Failure("Couldn't create the MP4 file.") }
    writer.startSession(atSourceTime: start)
    self.writer = writer
    self.video = video
    earlyVideo = []
    earlyAudio = []
  }

  private func drain() throws {
    do {
      try video?.drain()
      try audio?.drain()
    } catch {
      throw writer?.error ?? error
    }
  }

  private func write() throws {
    if writer == nil {
      guard !earlyVideo.isEmpty, audioPid < 0 || !earlyAudio.isEmpty else { return }
      try startWriter()
    }
    // The writer interleaves, so it can hold back one track until it gets more of the other.
    // Wait only while both have samples to offer.
    while true {
      try drain()
      guard let video, video.pending > 0, audio.map({ $0.pending > 0 }) ?? true else { return }
      try pause()
    }
  }

  private func pause() throws {
    if isCancelled() { throw Failure("Cancelled") }
    if let writer, writer.status == .failed { throw writer.error ?? Failure("Couldn't write the MP4 file.") }
    usleep(1000)
  }

  private func finish() throws {
    if writer == nil { try startWriter() }
    guard let writer, let video else { return }
    var isVideoDone = false
    var isAudioDone = audio == nil
    while !isVideoDone || !isAudioDone {
      try drain()
      // Marking a finished track lets the writer go on with the other one.
      if !isVideoDone, video.pending == 0 {
        video.input.markAsFinished()
        isVideoDone = true
      }
      if !isAudioDone, let audio, audio.pending == 0 {
        audio.input.markAsFinished()
        isAudioDone = true
      }
      if !isVideoDone || !isAudioDone { try pause() }
    }
    let done = DispatchSemaphore(value: 0)
    writer.finishWriting { done.signal() }
    done.wait()
    guard writer.status == .completed else { throw writer.error ?? Failure("Couldn't finish the MP4 file.") }
  }
}
