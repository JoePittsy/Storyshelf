import AVFoundation
import Capacitor
import MediaPlayer
import UIKit

// Built outside the plugin class: MPMediaItemArtwork calls its closure on a background queue.
private func makeArtwork(_ image: UIImage) -> MPMediaItemArtwork {
    MPMediaItemArtwork(boundsSize: image.size) { _ in image }
}

/// The trial's native audio player (AVPlayer). Lock screen and headphone commands are handled here, never through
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
        notifyListeners(name, data: data)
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
                    self.emit("remoteCommand", ["command": name])
                    action(event)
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
        player.pause()
        updateNowPlaying()
    }

    private func playItem(_ i: Int, at seconds: Double, play: Bool) {
        guard urls.indices.contains(i) else { return }
        index = i
        lastSeconds = seconds
        let item = AVPlayerItem(url: urls[i])
        item.audioTimePitchAlgorithm = .timeDomain // keeps the pitch at other speeds
        itemObservation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
            if item.status == .failed {
                let e = item.error as NSError?
                DispatchQueue.main.async { self?.emit("error", ["domain": e?.domain ?? "", "code": e?.code ?? 0]) }
            }
        }
        player.replaceCurrentItem(with: item)
        if seconds > 0 {
            player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
        }
        emit("trackchange", ["index": i])
        if play { startPlaying() } else { updateNowPlaying() }
    }

    private func fileEnded() {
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
            player.seek(to: CMTime(seconds: s, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
                DispatchQueue.main.async { self?.updateNowPlaying() }
            }
        } else {
            playItem(i, at: s, play: wantsToPlay)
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
        default: return "paused"
        }
    }

    private func statusChanged(_ status: AVPlayer.TimeControlStatus) {
        switch status {
        case .playing: emit("playing", place())
        case .waitingToPlayAtSpecifiedRate: emit("waiting", place())
        default: emit("pause", place())
        }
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
            let c = MPRemoteCommandCenter.shared()
            c.skipBackwardCommand.preferredIntervals = [NSNumber(value: self.skipBack)]
            c.skipForwardCommand.preferredIntervals = [NSNumber(value: self.skipForward)]
            self.wantsToPlay = false
            self.player.pause()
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

    @objc func getState(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var state = self.place()
            state["status"] = self.statusName()
            state["rate"] = Double(self.rate)
            state["duration"] = self.durations.reduce(0, +)
            state["loaded"] = self.player.currentItem != nil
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
            self.player.pause()
            self.player.replaceCurrentItem(with: nil)
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            self.log("stop")
            call.resolve()
        }
    }
}
