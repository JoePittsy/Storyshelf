import AVFoundation
import Capacitor
import MediaPlayer
import Network
import UIKit

// Built outside the plugin class: MPMediaItemArtwork calls its closure on a background queue.
private func makeArtwork(_ image: UIImage) -> MPMediaItemArtwork {
    MPMediaItemArtwork(boundsSize: image.size) { _ in image }
}

/// The app's audio player (AVPlayer), driven by the web code's engine. Lock screen and headphone commands are handled here, never through
/// JavaScript, so they work when the web view is suspended. `log` is the ground truth of what happened while JS slept.
/// File addresses are never logged: a session address works like a credential.
@objc(NativePlayerPlugin)
public class NativePlayerPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NativePlayerPlugin"
    public let jsName = "NativePlayer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "load", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "seek", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSleep", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVolume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSkip", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getNativeLog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    private let player = AVPlayer()
    private var urls: [URL] = []
    private var durations: [Double] = []
    private var index = 0
    private var rate: Float = 1
    private var skipBack = 30.0
    private var skipForward = 30.0
    private var title = ""
    private var author = ""
    private var artwork: MPMediaItemArtwork?
    private var wantsToPlay = false
    private var lastSeconds = 0.0 // the last place heard in this file, in case a failed item forgets it
    private var statusObservation: NSKeyValueObservation?
    private var itemObservation: NSKeyValueObservation?
    private var heartbeat: DispatchSourceTimer?
    private var timeObserver: Any? // AVPlayer stops calling back once this is let go
    private var pendingSeconds: Double? // where an unfinished seek is going: the place to report until it lands
    private var seekToken = 0
    private var reportedFailure: AVPlayerItem?
    // A weak signal: the stream drops or stalls while playing. The file is opened again at the same place, after a short
    // wait, rather than the book stopping; meanwhile the web code hears `waiting` (buffering), not `pause` or `error`.
    private var retryWork: DispatchWorkItem?
    private var retries = 0
    private var retryingSince: TimeInterval?
    private var stallCheck: DispatchWorkItem?
    private let pathMonitor = NWPathMonitor()
    private var online = true
    // Real time spent playing since load, from the uptime clock (not the media clock, so speed doesn't scale it).
    private var playedBeforeMs = 0.0
    private var playingSince: TimeInterval?
    private var sleepAtPlayedMs: Double? // a playedMs() value
    private var sleepAtBook: Double?
    private var sleepEndedAt: Double?
    private var sleepTimer: DispatchSourceTimer?

    private var lines: [String] = []
    private let lock = NSLock()
    private static let stamp: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    // MARK: Log and events

    private func log(_ text: String) {
        lock.lock()
        lines.append("\(Self.stamp.string(from: Date())) \(text)")
        if lines.count > 600 { lines.removeFirst(lines.count - 600) }
        lock.unlock()
    }

    private func emit(_ name: String, _ data: [String: Any] = [:]) {
        if name != "timeupdate" { log("\(name) \(data)") }
        var sent = data
        sent["at"] = Date().timeIntervalSince1970 * 1000 // JavaScript may hear it long after, and must know
        notifyListeners(name, data: sent)
    }

    private func place() -> [String: Any] {
        ["index": index, "seconds": fileSeconds(), "bookSeconds": bookSeconds()]
    }

    // MARK: Set-up

    override public func load() {
        let centre = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        centre.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] n in
            self?.interrupted(n)
        }
        centre.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] n in
            self?.routeChanged(n)
        }
        centre.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: .main) { [weak self] n in
            if let item = n.object as? AVPlayerItem, item === self?.player.currentItem { self?.fileEnded() }
        }
        let app: [(Notification.Name, String)] = [
            (UIApplication.didEnterBackgroundNotification, "app background"),
            (UIApplication.willEnterForegroundNotification, "app foreground"),
            (UIApplication.protectedDataWillBecomeUnavailableNotification, "device locking"),
            (UIApplication.protectedDataDidBecomeAvailableNotification, "device unlocked"),
        ]
        for (name, text) in app {
            centre.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.log(text) }
        }
        statusObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] p, _ in
            let status = p.timeControlStatus
            DispatchQueue.main.async { self?.statusChanged(status) }
        }
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 1, preferredTimescale: 600), queue: .main) { [weak self] _ in
            guard let self = self, self.player.timeControlStatus == .playing else { return }
            self.checkSleep()
            guard self.player.timeControlStatus == .playing else { return } // the check may have stopped the book
            self.lastSeconds = self.fileSeconds()
            self.emit("timeupdate", self.place())
        }
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + 30, repeating: 30)
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            let app = UIApplication.shared.applicationState == .active ? "active" : "not active"
            self.log("heartbeat app=\(app) status=\(self.statusName()) file=\(self.index) book=\(Int(self.bookSeconds()))s")
        }
        timer.resume()
        heartbeat = timer
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let up = path.status == .satisfied
            DispatchQueue.main.async { self?.networkChanged(up) }
        }
        pathMonitor.start(queue: .global(qos: .utility))
        setUpRemoteCommands()
        log("plugin loaded")
    }

    private func setUpRemoteCommands() {
        let c = MPRemoteCommandCenter.shared()
        c.nextTrackCommand.isEnabled = false
        c.previousTrackCommand.isEnabled = false
        func on(_ command: MPRemoteCommand, _ name: String, _ action: @escaping (MPRemoteCommandEvent) -> Void) {
            command.isEnabled = true
            command.addTarget { [weak self] event in
                guard let self = self, self.player.currentItem != nil else { return .noActionableNowPlayingItem }
                let run = {
                    action(event)
                    var data = self.place() // after the command: a skip or scrub reports its target
                    data["command"] = name
                    self.emit("remoteCommand", data)
                }
                // Straight away where possible: iOS wakes a suspended app only briefly, and audio must start in that time.
                if Thread.isMainThread { run() } else { DispatchQueue.main.sync(execute: run) }
                return .success
            }
        }
        on(c.playCommand, "play") { [weak self] _ in self?.startPlaying() }
        on(c.pauseCommand, "pause") { [weak self] _ in self?.pausePlayback() }
        on(c.togglePlayPauseCommand, "togglePlayPause") { [weak self] _ in
            guard let self = self else { return }
            if self.player.timeControlStatus == .paused { self.startPlaying() } else { self.pausePlayback() }
        }
        on(c.skipBackwardCommand, "skipBackward") { [weak self] e in
            guard let self = self else { return }
            self.seekBook(self.bookSeconds() - ((e as? MPSkipIntervalCommandEvent)?.interval ?? self.skipBack))
        }
        on(c.skipForwardCommand, "skipForward") { [weak self] e in
            guard let self = self else { return }
            self.seekBook(self.bookSeconds() + ((e as? MPSkipIntervalCommandEvent)?.interval ?? self.skipForward))
        }
        on(c.changePlaybackPositionCommand, "changePlaybackPosition") { [weak self] e in
            if let t = (e as? MPChangePlaybackPositionCommandEvent)?.positionTime { self?.seekBook(t) }
        }
    }

    // MARK: Playback

    private func startPlaying() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .spokenAudio)
            try session.setActive(true)
        } catch {
            log("audio session failed: \((error as NSError).domain) \((error as NSError).code)")
        }
        wantsToPlay = true
        sleepEndedAt = nil
        // Play pressed while a reopen waits: the check below reopens it now instead.
        retryWork?.cancel()
        retryWork = nil
        // The stream can die during a long pause, and a failed item never plays again: open the file afresh.
        if player.currentItem?.status == .failed {
            let at = fileSeconds() > 0 ? fileSeconds() : lastSeconds
            log("reopening file \(index) at \(Int(at))s")
            playItem(index, at: at, play: false)
        }
        player.defaultRate = rate // play() starts at this speed, after a pause or a change of file
        emit("play", place())
        player.play()
        updateNowPlaying()
    }

    private func pausePlayback() {
        wantsToPlay = false
        stopRetrying()
        player.pause()
        updateNowPlaying()
    }

    private func playItem(_ i: Int, at seconds: Double, play: Bool) {
        guard urls.indices.contains(i) else { return }
        index = i
        lastSeconds = seconds
        let item = AVPlayerItem(url: urls[i])
        item.audioTimePitchAlgorithm = .timeDomain // keeps the pitch at other speeds
        // Read well ahead while the signal is there (5 minutes is about 5 MB of speech), so a dead spot plays from memory.
        item.preferredForwardBufferDuration = Self.bufferAhead
        itemObservation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
            if item.status == .failed { DispatchQueue.main.async { self?.reportFailure(item) } }
        }
        player.replaceCurrentItem(with: item)
        if seconds > 0 {
            seekPlayer(seconds)
        } else {
            seekToken += 1
            pendingSeconds = nil
        }
        emit("trackchange", ["index": i])
        if play { startPlaying() } else { updateNowPlaying() }
    }

    /// Once per item, and from the pause that follows too, so `error` always comes first. A dropped stream while
    /// playing is tried again (see `retryAfterDrop`) and reported as `waiting`; only a file that can't play, or a drop
    /// that outlasts the retries, is an `error`.
    private func reportFailure(_ item: AVPlayerItem?) {
        guard let item = item, item.status == .failed, item !== reportedFailure else { return }
        reportedFailure = item
        let e = item.error as NSError?
        let code = "\(e?.domain ?? "") \(e?.code ?? 0)"
        if Self.isNotFound(e) {
            if retryNotFound() { return emit("waiting", place()) }
        } else if !Self.cannotPlay(e), retryAfterDrop(code) {
            return emit("waiting", place())
        }
        stopRetrying()
        emit("error", ["domain": e?.domain ?? "", "code": e?.code ?? 0])
    }

    // MARK: Weak signal

    private static let bufferAhead: TimeInterval = 300
    /// Waits between tries with a signal. With none, it waits for one instead (see `networkChanged`).
    private static let retryDelays: [Double] = [1, 2, 4, 8, 15, 15]
    /// How long to keep trying with no signal at all before saying the book stopped.
    private static let offlineLimit: TimeInterval = 600
    /// How long playback may wait with nothing more arriving before the connection counts as dead.
    private static let stallLimit: TimeInterval = 20
    /// AVFoundation's "can't read or decode this file" codes: trying again won't help.
    private static let undecodable: Set<Int> = [-11828, -11833, -11838, -11853]

    /// "Not found" from the server (CoreMedia's HTTP 404). In a chunked stream it is first of all a chunk not made yet:
    /// after a jump far ahead ABS answers 404 once and restarts its chunking there, to be asked again (about a second
    /// later). After a few quick tries it means the session has gone, which the web code replaces when it hears `error`.
    private static let notFound = -12938
    private static let notFoundDelays: [Double] = [1, 2, 4]
    private var notFoundTries = 0

    private static func has(_ e: NSError?, _ match: (NSError) -> Bool) -> Bool {
        var next = e
        while let x = next {
            if match(x) { return true }
            next = x.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
    }

    private static func cannotPlay(_ e: NSError?) -> Bool {
        has(e) { $0.domain == AVFoundationErrorDomain && undecodable.contains($0.code) }
    }

    private static func isNotFound(_ e: NSError?) -> Bool {
        has(e) { $0.domain == "CoreMediaErrorDomain" && $0.code == notFound }
    }

    /// A chunk not made yet: open the stream again at the same place shortly, a few times. False once they're used up.
    private func retryNotFound() -> Bool {
        guard notFoundTries < Self.notFoundDelays.count, !urls.isEmpty else { return false }
        if retryWork != nil { return true }
        let delay = Self.notFoundDelays[notFoundTries]
        notFoundTries += 1
        log("not found (chunk not made yet?), try \(notFoundTries): reopening in \(Int(delay))s")
        let wasPlaying = wantsToPlay
        let work = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.retryWork = nil
            let at = self.fileSeconds() > 0 ? self.fileSeconds() : self.lastSeconds
            self.playItem(self.index, at: at, play: wasPlaying && self.wantsToPlay)
        }
        retryWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
        return true
    }

    /// Schedules the current file to be opened again where it was. False once the tries are used up (with a signal) or
    /// the time is (without one), or when the listener isn't playing.
    private func retryAfterDrop(_ why: String) -> Bool {
        guard wantsToPlay, !urls.isEmpty else { return false }
        if retryWork != nil { return true }
        let now = ProcessInfo.processInfo.systemUptime
        if retryingSince == nil { retryingSince = now }
        let waitForSignal = !online
        if waitForSignal {
            if now - (retryingSince ?? now) > Self.offlineLimit { return false }
        } else if retries >= Self.retryDelays.count {
            return false
        }
        let delay = waitForSignal ? 15 : Self.retryDelays[retries]
        if !waitForSignal { retries += 1 }
        let attempt = waitForSignal ? "no signal" : "try " + String(retries)
        log("stream dropped (\(why)), \(attempt): reopening in \(Int(delay))s")
        let work = DispatchWorkItem { [weak self] in self?.reopen() }
        retryWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
        return true
    }

    private func reopen() {
        retryWork = nil
        guard wantsToPlay else { return }
        let at = fileSeconds() > 0 ? fileSeconds() : lastSeconds
        log("reopening file \(index) at \(Int(at))s")
        playItem(index, at: at, play: true)
    }

    private func stopRetrying() {
        retryWork?.cancel()
        retryWork = nil
        notFoundTries = 0
        stallCheck?.cancel()
        stallCheck = nil
        retries = 0
        retryingSince = nil
    }

    private func networkChanged(_ up: Bool) {
        guard up != online else { return }
        online = up
        log(up ? "network back" : "network gone")
        // Back from no signal with a retry waiting: try now rather than at the end of the wait.
        if up, let work = retryWork {
            work.cancel()
            reopen()
        }
    }

    /// The end of what has arrived for the current file, in seconds.
    private func bufferedEnd() -> Double {
        guard let r = player.currentItem?.loadedTimeRanges.last?.timeRangeValue else { return 0 }
        let end = CMTimeRangeGetEnd(r).seconds
        return end.isFinite ? end : 0
    }

    /// Waiting to play: if nothing more arrives for a while, the connection has died without saying so. Open it again.
    private func watchStall() {
        stallCheck?.cancel()
        let before = bufferedEnd()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.stallCheck = nil
            guard self.wantsToPlay, self.player.timeControlStatus == .waitingToPlayAtSpecifiedRate else { return }
            if self.bufferedEnd() > before { return self.watchStall() } // still arriving, slowly: keep waiting
            if !self.retryAfterDrop("stalled") {
                self.log("stalled: giving up")
                self.stopRetrying()
                self.emit("error", ["domain": NSURLErrorDomain, "code": NSURLErrorTimedOut])
            }
        }
        stallCheck = work
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.stallLimit, execute: work)
    }

    private func fileEnded() {
        if let at = sleepAtBook, at <= durations.prefix(index + 1).reduce(0, +) + 0.5 {
            // The limit is the end of this file: stop here, and wait at the start of the next one.
            sleepStops()
            if index + 1 < urls.count { playItem(index + 1, at: 0, play: false) }
            return
        }
        if index + 1 < urls.count {
            playItem(index + 1, at: 0, play: true)
        } else {
            wantsToPlay = false
            emit("ended", place())
            updateNowPlaying()
        }
    }

    private func seekFile(_ i: Int, _ seconds: Double) {
        let s = max(0, seconds)
        if i == index {
            seekPlayer(s)
        } else {
            playItem(i, at: s, play: wantsToPlay)
        }
    }

    private func seekPlayer(_ seconds: Double) {
        seekToken += 1
        let token = seekToken
        pendingSeconds = seconds
        player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] finished in
            DispatchQueue.main.async {
                // A newer seek has its own say. One cut short on a working file lets go too, or the place would stick at
                // its target while the book plays on; on a dead file the target is the only place known.
                guard let self = self, token == self.seekToken else { return }
                if finished || self.player.currentItem?.status == .readyToPlay { self.pendingSeconds = nil }
                self.updateNowPlaying()
            }
        }
    }

    /// A position in book time, which may be in another file.
    private func seekBook(_ t: Double) {
        let target = max(0, min(t, durations.reduce(0, +)))
        guard !durations.isEmpty else { return seekFile(index, t) }
        var start = 0.0
        for (i, d) in durations.enumerated() {
            if target < start + d || i == durations.count - 1 { return seekFile(i, target - start) }
            start += d
        }
    }

    private func fileSeconds() -> Double {
        if let p = pendingSeconds { return p }
        let s = player.currentTime().seconds
        return s.isFinite ? s : 0
    }

    private func bookSeconds() -> Double {
        durations.prefix(index).reduce(0, +) + fileSeconds()
    }

    private func statusName() -> String {
        switch player.timeControlStatus {
        case .playing: return "playing"
        case .waitingToPlayAtSpecifiedRate: return "waiting"
        default: return retryWork != nil ? "waiting" : "paused"
        }
    }

    private func statusChanged(_ status: AVPlayer.TimeControlStatus) {
        if status == .playing {
            if playingSince == nil { playingSince = ProcessInfo.processInfo.systemUptime }
        } else if let since = playingSince {
            playedBeforeMs += (ProcessInfo.processInfo.systemUptime - since) * 1000
            playingSince = nil
        }
        switch status {
        case .playing:
            stopRetrying()
            emit("playing", place())
        case .waitingToPlayAtSpecifiedRate:
            if wantsToPlay && stallCheck == nil { watchStall() }
            emit("waiting", place())
        default:
            stallCheck?.cancel()
            stallCheck = nil
            reportFailure(player.currentItem)
            // A dropped stream about to be opened again: still buffering, as far as the listener is concerned.
            emit(retryWork != nil ? "waiting" : "pause", place())
        }
        updateNowPlaying()
    }

    private func playedMs() -> Double {
        playedBeforeMs + (playingSince.map { (ProcessInfo.processInfo.systemUptime - $0) * 1000 } ?? 0)
    }

    private func applySkip() {
        let c = MPRemoteCommandCenter.shared()
        c.skipBackwardCommand.preferredIntervals = [NSNumber(value: skipBack)]
        c.skipForwardCommand.preferredIntervals = [NSNumber(value: skipForward)]
    }

    private func clearSleep() {
        sleepAtPlayedMs = nil
        sleepAtBook = nil
        sleepTimer?.cancel()
        sleepTimer = nil
    }

    /// Runs on the main queue off a timer of its own: audio keeps the app running while locked, and JavaScript isn't involved.
    private func armSleep() {
        guard sleepAtPlayedMs != nil || sleepAtBook != nil else { return clearSleep() }
        guard sleepTimer == nil else { return }
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + 0.1, repeating: 0.1)
        timer.setEventHandler { [weak self] in self?.checkSleep() }
        timer.resume()
        sleepTimer = timer
    }

    private func checkSleep() {
        guard player.timeControlStatus != .paused else { return }
        let byTime = sleepAtPlayedMs.map { playedMs() >= $0 } ?? false
        let byPlace = sleepAtBook.map { bookSeconds() >= $0 } ?? false
        if byTime || byPlace { sleepStops() }
    }

    private func sleepStops() {
        clearSleep()
        wantsToPlay = false
        stopRetrying()
        player.pause()
        player.volume = 1 // JavaScript may have been suspended halfway through its fade
        sleepEndedAt = bookSeconds()
        emit("sleepEnd", place())
        updateNowPlaying()
    }

    private func interrupted(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        if type == .began {
            emit("interruption", ["type": "began"])
            return
        }
        let options = AVAudioSession.InterruptionOptions(rawValue: n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
        let resume = options.contains(.shouldResume)
        emit("interruption", ["type": "ended", "shouldResume": resume])
        if resume && wantsToPlay { startPlaying() }
    }

    private func routeChanged(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
            AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
        log("route lost (headphones unplugged)")
        pausePlayback()
    }

    private func updateNowPlaying() {
        guard player.currentItem != nil else { return }
        let playing = player.timeControlStatus != .paused
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: title,
            MPMediaItemPropertyArtist: author,
            MPMediaItemPropertyPlaybackDuration: durations.reduce(0, +),
            MPNowPlayingInfoPropertyElapsedPlaybackTime: bookSeconds(),
            MPNowPlayingInfoPropertyPlaybackRate: playing ? Double(rate) : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: Double(rate),
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        if let artwork = artwork { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
    }

    private func loadArtwork(_ address: String) {
        guard let url = URL(string: address) else { return }
        URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let data = data, let image = UIImage(data: data) else { return }
            DispatchQueue.main.async {
                self?.artwork = makeArtwork(image)
                self?.updateNowPlaying()
            }
        }.resume()
    }

    // MARK: Methods called from JavaScript

    @objc func load(_ call: CAPPluginCall) {
        guard let list = call.getArray("urls", String.self), !list.isEmpty else {
            return call.reject("urls is empty")
        }
        let files = list.compactMap { URL(string: $0) }
        guard files.count == list.count else { return call.reject("a file address is not valid") }
        let startAt = call.getObject("startAt")
        let startIndex = (startAt?["index"] as? Int) ?? 0
        let startSeconds = (startAt?["seconds"] as? Double) ?? 0
        let lengths = (call.getArray("durations") as? [Double]) ?? []
        DispatchQueue.main.async {
            self.urls = files
            self.durations = lengths.count == files.count ? lengths : []
            self.title = call.getString("title") ?? ""
            self.author = call.getString("author") ?? ""
            self.rate = call.getFloat("rate") ?? 1
            self.skipBack = call.getDouble("skipBack") ?? 30
            self.skipForward = call.getDouble("skipForward") ?? 30
            self.artwork = nil
            self.applySkip()
            self.clearSleep()
            self.sleepEndedAt = nil
            self.playedBeforeMs = 0
            self.playingSince = nil
            self.reportedFailure = nil
            self.wantsToPlay = false
            self.stopRetrying()
            self.player.pause()
            self.player.volume = 1
            self.log("load: \(files.count) files, start file \(startIndex) at \(Int(startSeconds))s, rate \(self.rate)")
            self.playItem(min(max(startIndex, 0), files.count - 1), at: startSeconds, play: false)
            if let cover = call.getString("coverUrl") { self.loadArtwork(cover) }
            call.resolve()
        }
    }

    @objc func play(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.startPlaying()
            call.resolve()
        }
    }

    @objc func pause(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.pausePlayback()
            call.resolve()
        }
    }

    /// { seconds, index? }: a place in a file (the current one when index is left out).
    @objc func seek(_ call: CAPPluginCall) {
        let seconds = call.getDouble("seconds") ?? 0
        let file = call.getInt("index")
        DispatchQueue.main.async {
            self.seekFile(file ?? self.index, seconds)
            call.resolve()
        }
    }

    @objc func setRate(_ call: CAPPluginCall) {
        guard let value = call.getFloat("rate"), value > 0 else { return call.reject("rate must be above 0") }
        DispatchQueue.main.async {
            self.rate = value
            self.player.defaultRate = value
            if self.player.timeControlStatus != .paused { self.player.rate = value }
            self.log("rate \(value)")
            self.updateNowPlaying()
            call.resolve()
        }
    }

    /// { playingMs?, atBookSeconds? }: stop the book after that much playing, or at that place. Empty clears it.
    @objc func setSleep(_ call: CAPPluginCall) {
        let ms = call.getDouble("playingMs")
        let at = call.getDouble("atBookSeconds")
        DispatchQueue.main.async {
            self.sleepEndedAt = nil
            self.sleepAtPlayedMs = ms.map { self.playedMs() + max(0, $0) }
            self.sleepAtBook = at
            self.armSleep()
            self.log("sleep \(ms.map { "\(Int($0))ms playing" } ?? "no time limit"), \(at.map { "at book \(Int($0))s" } ?? "no place limit")")
            call.resolve()
        }
    }

    @objc func setVolume(_ call: CAPPluginCall) {
        guard let value = call.getFloat("volume") else { return call.reject("volume is missing") }
        DispatchQueue.main.async {
            self.player.volume = min(max(value, 0), 1)
            call.resolve()
        }
    }

    @objc func setSkip(_ call: CAPPluginCall) {
        guard let back = call.getDouble("back"), let forward = call.getDouble("forward"), back > 0, forward > 0 else {
            return call.reject("back and forward must be above 0")
        }
        DispatchQueue.main.async {
            self.skipBack = back
            self.skipForward = forward
            self.applySkip()
            self.log("skip back \(Int(back))s, forward \(Int(forward))s")
            call.resolve()
        }
    }

    @objc func getState(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var state = self.place()
            state["status"] = self.statusName()
            state["rate"] = Double(self.rate)
            state["duration"] = self.durations.reduce(0, +)
            state["loaded"] = self.player.currentItem != nil
            state["sleepEndedAt"] = self.sleepEndedAt.map { $0 as Any } ?? NSNull()
            state["playedMs"] = self.playedMs()
            call.resolve(state)
        }
    }

    @objc func getNativeLog(_ call: CAPPluginCall) {
        lock.lock()
        let copy = lines
        lock.unlock()
        let info = Bundle.main.infoDictionary
        call.resolve([
            "entries": copy,
            "build": "\(info?["CFBundleShortVersionString"] ?? "?") (\(info?["CFBundleVersion"] ?? "?"))",
            "ios": UIDevice.current.systemVersion,
        ])
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.wantsToPlay = false
            self.stopRetrying()
            self.clearSleep()
            self.player.pause()
            self.player.replaceCurrentItem(with: nil)
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            self.log("stop")
            call.resolve()
        }
    }
}
