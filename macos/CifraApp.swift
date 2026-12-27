import AppKit
import Darwin
import Foundation
import WebKit

// MARK: - Embedded Local HTTP Server (Static Dist + YouTube MP3 Cache + HTTP 206 Range + Native Export)

final class CifraLocalServer {
    let port: UInt16
    private let webRoot: URL
    private let cacheDir: URL
    private let localAudioDir: URL
    private let importInboxFile: URL
    private let importInboxResultFile: URL
    private let googleAuthFile: URL
    private let serverFd: Int32
    private let downloadLock = NSLock()
    private var activeDownloads: Set<String> = []
    private let oauthLock = NSLock()
    private var oauthResults: [String: [String: String]] = [:]

    init(webRoot: URL) throws {
        self.webRoot = webRoot
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
        let appDir = appSupport.appendingPathComponent("Cifra", isDirectory: true)
        self.cacheDir = appDir.appendingPathComponent("audio-cache", isDirectory: true)
        self.localAudioDir = appDir.appendingPathComponent("local-audio", isDirectory: true)
        self.importInboxFile = appDir.appendingPathComponent("import-inbox.json", isDirectory: false)
        self.importInboxResultFile = appDir.appendingPathComponent("import-inbox-result.json", isDirectory: false)
        self.googleAuthFile = appDir.appendingPathComponent("google-auth.json", isDirectory: false)
        try? FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: localAudioDir, withIntermediateDirectories: true)
        // Clean up any leftover partial staging folders from a prior interrupted run
        try? FileManager.default.removeItem(at: cacheDir.appendingPathComponent(".staging", isDirectory: true))

        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw NSError(domain: "CifraServer", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to create socket"])
        }
        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))

        // Prefer deterministic localhost port 41573 so IndexedDB library persists cleanly across launches!
        func tryBind(_ candidatePort: UInt16) -> Bool {
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = candidatePort.bigEndian
            addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))
            return withUnsafePointer(to: &addr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { ptr in
                    Darwin.bind(fd, ptr, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
                }
            }
        }

        if !tryBind(41573) {
            guard tryBind(0) else {
                Darwin.close(fd)
                throw NSError(domain: "CifraServer", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to bind localhost port"])
            }
        }

        var boundAddr = sockaddr_in()
        var addrLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        withUnsafeMutablePointer(to: &boundAddr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { ptr in
                _ = Darwin.getsockname(fd, ptr, &addrLen)
            }
        }
        self.port = UInt16(bigEndian: boundAddr.sin_port)

        guard Darwin.listen(fd, 64) == 0 else {
            Darwin.close(fd)
            throw NSError(domain: "CifraServer", code: 3, userInfo: [NSLocalizedDescriptionKey: "Failed to listen"])
        }
        self.serverFd = fd
    }

    func start() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            while true {
                var clientAddr = sockaddr_in()
                var len = socklen_t(MemoryLayout<sockaddr_in>.size)
                let clientFd = withUnsafeMutablePointer(to: &clientAddr) {
                    $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { ptr in
                        Darwin.accept(self.serverFd, ptr, &len)
                    }
                }
                if clientFd < 0 { continue }
                DispatchQueue.global(qos: .userInitiated).async {
                    self.handleClient(clientFd)
                }
            }
        }
    }

    private func readAllRequest(_ fd: Int32) -> (method: String, target: String, headers: [String: String], body: Data)? {
        var raw = Data()
        var buf = [UInt8](repeating: 0, count: 16384)
        var headerEnd: Data.Index? = nil
        let separator = Data("\r\n\r\n".utf8)

        while headerEnd == nil {
            let n = Darwin.read(fd, &buf, buf.count)
            if n <= 0 { return nil }
            raw.append(buf, count: n)
            if let range = raw.range(of: separator) {
                headerEnd = range.upperBound
            }
            if raw.count > 128 * 1024 && headerEnd == nil { return nil }
        }

        guard let bodyStart = headerEnd else { return nil }
        let headerData = raw.subdata(in: 0..<(bodyStart - 4))
        guard let headerText = String(data: headerData, encoding: .utf8) else { return nil }
        let lines = headerText.components(separatedBy: "\r\n")
        guard let reqLine = lines.first else { return nil }
        let parts = reqLine.split(separator: " ", omittingEmptySubsequences: true)
        guard parts.count >= 2 else { return nil }

        let method = String(parts[0])
        let target = String(parts[1])
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            if let idx = line.firstIndex(of: ":") {
                let k = line[..<idx].trimmingCharacters(in: .whitespaces).lowercased()
                let v = line[line.index(after: idx)...].trimmingCharacters(in: .whitespaces)
                headers[k] = v
            }
        }

        let contentLength = Int(headers["content-length"] ?? "0") ?? 0
        var body = Data(raw.subdata(in: bodyStart..<raw.count))
        while body.count < contentLength {
            let remaining = min(buf.count, contentLength - body.count)
            let n = Darwin.read(fd, &buf, remaining)
            if n <= 0 { break }
            body.append(buf, count: n)
        }
        return (method, target, headers, body)
    }

    private func writeAll(_ fd: Int32, _ data: Data) {
        data.withUnsafeBytes { rawPtr in
            guard let base = rawPtr.baseAddress else { return }
            var sent = 0
            while sent < data.count {
                let n = Darwin.write(fd, base.advanced(by: sent), data.count - sent)
                if n < 0 {
                    if errno == EINTR { continue }
                    break
                }
                if n == 0 { break }
                sent += n
            }
        }
    }

    private func sendResponse(_ fd: Int32, status: String, contentType: String, body: Data, extraHeaders: [String] = []) {
        var header = "HTTP/1.1 \(status)\r\n"
        header += "Content-Type: \(contentType)\r\n"
        header += "Content-Length: \(body.count)\r\n"
        header += "Access-Control-Allow-Origin: *\r\n"
        for h in extraHeaders {
            header += "\(h)\r\n"
        }
        header += "Connection: close\r\n\r\n"
        writeAll(fd, Data(header.utf8))
        if !body.isEmpty {
            writeAll(fd, body)
        }
    }

    private func sendJson(_ fd: Int32, status: String, obj: [String: Any]) {
        let data = (try? JSONSerialization.data(withJSONObject: obj, options: [])) ?? Data("{}".utf8)
        sendResponse(fd, status: status, contentType: "application/json; charset=utf-8", body: data)
    }

    private func handleClient(_ fd: Int32) {
        defer { Darwin.close(fd) }
        var noSigPipe: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
        var tv = timeval(tv_sec: 15, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        guard let req = readAllRequest(fd) else { return }
        if req.method == "OPTIONS" {
            sendResponse(
                fd,
                status: "204 No Content",
                contentType: "text/plain",
                body: Data(),
                extraHeaders: ["Access-Control-Allow-Methods: GET, POST, DELETE, HEAD, OPTIONS", "Access-Control-Allow-Headers: Content-Type, Range"]
            )
            return
        }

        let comps = URLComponents(string: "http://127.0.0.1\(req.target)")
        let path = comps?.path ?? "/"

        // 1. YouTube MP3 Cache Download
        if path == "/api/yt-cache/download" && req.method == "POST" {
            handleYtCacheDownload(fd, body: req.body)
            return
        }

        // 2. YouTube MP3 Range Streaming
        if path.hasPrefix("/api/yt-cache/file/") && (req.method == "GET" || req.method == "HEAD") {
            let filename = String(path.dropFirst("/api/yt-cache/file/".count))
            handleAudioFileStream(fd, filename: filename, method: req.method, rangeHeader: req.headers["range"])
            return
        }

        // 2b. Persistent Local Audio Storage (~/Library/Application Support/Cifra/local-audio)
        if path == "/api/audio/compress" && req.method == "POST" {
            let filename = comps?.queryItems?.first(where: { $0.name == "filename" })?.value ?? "audio.mp3"
            handleCompressAudioToMp3(fd, filename: filename, body: req.body)
            return
        }

        if path == "/api/local-audio/save" && req.method == "POST" {
            let songId = comps?.queryItems?.first(where: { $0.name == "songId" })?.value ?? ""
            let filename = comps?.queryItems?.first(where: { $0.name == "filename" })?.value ?? "audio.mp3"
            handleSaveLocalAudio(fd, songId: songId, filename: filename, body: req.body)
            return
        }

        if path.hasPrefix("/api/local-audio/file/") {
            let rawId = String(path.dropFirst("/api/local-audio/file/".count))
            let songId = rawId.removingPercentEncoding ?? rawId
            if req.method == "DELETE" {
                handleDeleteLocalAudio(fd, songId: songId)
                return
            }
            if req.method == "GET" || req.method == "HEAD" {
                handleGetLocalAudio(fd, songId: songId, method: req.method, rangeHeader: req.headers["range"])
                return
            }
        }

        // 3. oEmbed Proxy (Zero CORS for YouTube/Spotify title & artist auto-fill)
        if path == "/api/oembed" && req.method == "GET" {
            let targetUrl = comps?.queryItems?.first(where: { $0.name == "url" })?.value ?? ""
            handleOembedProxy(fd, targetUrl: targetUrl)
            return
        }

        // 3b. In-App GitHub Releases Update Checker & Auto-Installer (macOS)
        if path == "/api/app-update/check" && req.method == "GET" {
            handleAppUpdateCheck(fd)
            return
        }

        if path == "/api/app-update/install" && req.method == "POST" {
            handleAppUpdateInstall(fd, body: req.body)
            return
        }

        // 4. Native Export (PDF & MusicXML -> NSSavePanel / Downloads + Reveal in Finder)
        if path == "/api/export-file" && req.method == "POST" {
            let filename = comps?.queryItems?.first(where: { $0.name == "filename" })?.value ?? "Cifra.pdf"
            handleNativeExport(fd, filename: filename, body: req.body)
            return
        }

        // 4b. Local Import Inbox (~/Library/Application Support/Cifra/import-inbox.json)
        if path == "/api/import-inbox" {
            if req.method == "GET" {
                if let data = try? Data(contentsOf: importInboxFile), !data.isEmpty {
                    sendResponse(fd, status: "200 OK", contentType: "application/json; charset=utf-8", body: data)
                } else {
                    sendResponse(fd, status: "204 No Content", contentType: "text/plain", body: Data())
                }
                return
            }
            if req.method == "DELETE" {
                try? FileManager.default.removeItem(at: importInboxFile)
                sendJson(fd, status: "200 OK", obj: ["ok": true])
                return
            }
        }
        if path == "/api/import-inbox/result" && req.method == "POST" {
            try? req.body.write(to: importInboxResultFile, options: .atomic)
            sendJson(fd, status: "200 OK", obj: ["ok": true])
            return
        }

        // 4c. Native Google OAuth 2.0 Loopback & Secure Local Token Storage
        if path == "/api/oauth/google/start" && req.method == "POST" {
            handleGoogleOAuthStart(fd, body: req.body)
            return
        }
        if path == "/oauth/google/callback" && req.method == "GET" {
            handleGoogleOAuthCallback(fd, queryItems: comps?.queryItems ?? [])
            return
        }
        if path == "/api/oauth/google/result" && req.method == "GET" {
            let state = comps?.queryItems?.first(where: { $0.name == "state" })?.value ?? ""
            handleGoogleOAuthResult(fd, state: state)
            return
        }
        if path == "/api/oauth/google/tokens" {
            if req.method == "GET" {
                if let data = try? Data(contentsOf: googleAuthFile), !data.isEmpty {
                    sendResponse(fd, status: "200 OK", contentType: "application/json; charset=utf-8", body: data)
                } else {
                    sendResponse(fd, status: "204 No Content", contentType: "text/plain", body: Data())
                }
                return
            }
            if req.method == "POST" {
                try? req.body.write(to: googleAuthFile, options: .atomic)
                try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: googleAuthFile.path)
                sendJson(fd, status: "200 OK", obj: ["ok": true])
                return
            }
            if req.method == "DELETE" {
                try? FileManager.default.removeItem(at: googleAuthFile)
                sendJson(fd, status: "200 OK", obj: ["ok": true])
                return
            }
        }

        // 5. Static Frontend Bundle (webRoot)
        handleStaticFile(fd, path: path, method: req.method)
    }

    // MARK: - Native Google OAuth 2.0 Loopback Handlers
    private func handleGoogleOAuthStart(_ fd: Int32, body: Data) {
        guard
            let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
            let authUrlStr = obj["authUrl"] as? String,
            let state = obj["state"] as? String,
            !state.isEmpty,
            authUrlStr.hasPrefix("https://accounts.google.com/"),
            let url = URL(string: authUrlStr)
        else {
            sendJson(fd, status: "400 Bad Request", obj: ["ok": false, "error": "URL OAuth inválida."])
            return
        }

        oauthLock.lock()
        oauthResults.removeValue(forKey: state)
        oauthLock.unlock()

        DispatchQueue.main.async {
            NSWorkspace.shared.open(url)
        }
        sendJson(fd, status: "200 OK", obj: ["ok": true])
    }

    private func handleGoogleOAuthCallback(_ fd: Int32, queryItems: [URLQueryItem]) {
        let code = queryItems.first(where: { $0.name == "code" })?.value ?? ""
        let state = queryItems.first(where: { $0.name == "state" })?.value ?? ""
        let error = queryItems.first(where: { $0.name == "error" })?.value ?? ""
        let errorDescription = queryItems.first(where: { $0.name == "error_description" })?.value ?? ""

        if !state.isEmpty {
            var payload: [String: String] = ["state": state]
            if !code.isEmpty { payload["code"] = code }
            if !error.isEmpty { payload["error"] = error }
            if !errorDescription.isEmpty { payload["errorDescription"] = errorDescription }
            oauthLock.lock()
            oauthResults[state] = payload
            oauthLock.unlock()
        }

        DispatchQueue.main.async {
            NSApp.activate(ignoringOtherApps: true)
        }

        let title = error.isEmpty ? "Login Google concluído!" : "Login cancelado"
        let msg = error.isEmpty
            ? "Você já pode fechar esta aba e voltar para o aplicativo Cifra."
            : "O login não foi concluído. Você pode fechar esta aba."
        let html = """
        <!doctype html>
        <html lang="pt-BR"><head><meta charset="utf-8"><title>Cifra — Login Google</title>
        <style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#242424;color:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,sans-serif;text-align:center;padding:24px}.card{background:#2f2f2f;border:1px solid rgba(255,255,255,.12);border-radius:16px;padding:28px 32px;max-width:380px}h1{margin:0 0 8px;font-size:18px;color:#fbbf24}p{margin:0;font-size:13px;color:#d4d4d4;line-height:1.5}</style>
        </head><body><div class="card"><h1>\(title)</h1><p>\(msg)</p></div></body></html>
        """
        sendResponse(fd, status: "200 OK", contentType: "text/html; charset=utf-8", body: Data(html.utf8))
    }

    private func handleGoogleOAuthResult(_ fd: Int32, state: String) {
        guard !state.isEmpty else {
            sendResponse(fd, status: "204 No Content", contentType: "text/plain", body: Data())
            return
        }
        oauthLock.lock()
        let result = oauthResults.removeValue(forKey: state)
        oauthLock.unlock()

        if let payload = result {
            sendJson(fd, status: "200 OK", obj: payload)
        } else {
            sendResponse(fd, status: "204 No Content", contentType: "text/plain", body: Data())
        }
    }

    // MARK: - Static Web Files
    private func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json", "webmanifest": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "ttf": return "font/ttf"
        case "otf": return "font/otf"
        case "woff2": return "font/woff2"
        case "mp3": return "audio/mpeg"
        case "wav": return "audio/wav"
        case "m4a", "aac": return "audio/mp4"
        case "flac": return "audio/flac"
        case "webm": return "audio/webm"
        case "ogg", "opus": return "audio/ogg"
        default: return "application/octet-stream"
        }
    }

    private func handleStaticFile(_ fd: Int32, path: String, method: String) {
        let rel = path == "/" ? "index.html" : String(path.dropFirst())
        let safeUrl = webRoot.appendingPathComponent(rel).standardizedFileURL
        guard safeUrl.path.hasPrefix(webRoot.standardizedFileURL.path) else {
            sendResponse(fd, status: "403 Forbidden", contentType: "text/plain", body: Data("Forbidden".utf8))
            return
        }
        var target = safeUrl
        if !FileManager.default.fileExists(atPath: target.path) {
            target = webRoot.appendingPathComponent("index.html")
        }
        guard let data = try? Data(contentsOf: target) else {
            sendResponse(fd, status: "404 Not Found", contentType: "text/plain", body: Data("Not Found".utf8))
            return
        }
        let mime = mimeType(for: target.pathExtension)
        if method == "HEAD" {
            let header = "HTTP/1.1 200 OK\r\nContent-Type: \(mime)\r\nContent-Length: \(data.count)\r\nConnection: close\r\n\r\n"
            writeAll(fd, Data(header.utf8))
            return
        }
        sendResponse(fd, status: "200 OK", contentType: mime, body: data)
    }

    // MARK: - YouTube MP3 Cache & Range Streaming
    private func isValidVideoId(_ id: String) -> Bool {
        guard id.count == 11 else { return false }
        return id.unicodeScalars.allSatisfy {
            ($0 >= "a" && $0 <= "z") || ($0 >= "A" && $0 <= "Z") || ($0 >= "0" && $0 <= "9") || $0 == "_" || $0 == "-"
        }
    }

    private func findCachedAudio(_ videoId: String, in dir: URL? = nil) -> (filename: String, url: URL, size: UInt64)? {
        let baseDir = dir ?? cacheDir
        for ext in ["mp3", "m4a", "webm", "opus"] {
            let name = "\(videoId).\(ext)"
            let url = baseDir.appendingPathComponent(name)
            if let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
               let size = attrs[.size] as? UInt64, size > 4096 {
                return (name, url, size)
            }
        }
        return nil
    }

    private func findExecutable(_ candidates: [String]) -> String? {
        for c in candidates {
            if FileManager.default.isExecutableFile(atPath: c) { return c }
        }
        return nil
    }

    private func cleanupOldCache() {
        let allowedExts: Set<String> = ["mp3", "m4a", "webm", "opus"]
        guard let urls = try? FileManager.default.contentsOfDirectory(at: cacheDir, includingPropertiesForKeys: [.contentModificationDateKey, .isRegularFileKey]) else { return }
        let audioUrls = urls.filter { u in
            let vals = try? u.resourceValues(forKeys: [.isRegularFileKey])
            return (vals?.isRegularFile ?? false) && allowedExts.contains(u.pathExtension.lowercased())
        }
        let sorted = audioUrls.sorted { a, b in
            let da = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let db = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return da > db
        }
        let cutoff = Date().addingTimeInterval(-60 * 60 * 24 * 7)
        for (i, u) in sorted.enumerated() {
            let mod = (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date()
            if i >= 40 || mod < cutoff {
                try? FileManager.default.removeItem(at: u)
            }
        }
    }

    private func handleYtCacheDownload(_ fd: Int32, body: Data) {
        guard let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
              let videoId = (json["videoId"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              isValidVideoId(videoId) else {
            sendJson(fd, status: "400 Bad Request", obj: ["ok": false, "error": "ID de vídeo YouTube inválido."])
            return
        }

        if let hit = findCachedAudio(videoId) {
            sendJson(fd, status: "200 OK", obj: [
                "ok": true,
                "cached": true,
                "filename": hit.filename,
                "sizeBytes": hit.size,
                "audioUrl": "/api/yt-cache/file/\(hit.filename)",
            ])
            return
        }

        // Wait if another request is already downloading this videoId
        while true {
            downloadLock.lock()
            let already = activeDownloads.contains(videoId)
            if !already {
                activeDownloads.insert(videoId)
                downloadLock.unlock()
                break
            }
            downloadLock.unlock()
            Thread.sleep(forTimeInterval: 0.2)
            if let hit = findCachedAudio(videoId) {
                sendJson(fd, status: "200 OK", obj: [
                    "ok": true,
                    "cached": true,
                    "filename": hit.filename,
                    "sizeBytes": hit.size,
                    "audioUrl": "/api/yt-cache/file/\(hit.filename)",
                ])
                return
            }
        }

        defer {
            downloadLock.lock()
            activeDownloads.remove(videoId)
            downloadLock.unlock()
        }

        cleanupOldCache()
        let home = NSHomeDirectory()
        let resPath = Bundle.main.resourcePath ?? ""
        guard let ytDlp = findExecutable([
            "\(resPath)/yt-dlp",
            "\(home)/.local/share/youtube-mp3/yt-dlp",
            "/opt/homebrew/bin/yt-dlp",
            "/usr/local/bin/yt-dlp",
            "\(home)/.local/bin/yt-dlp",
        ]) else {
            sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": "yt-dlp não encontrado."])
            return
        }

        let ffmpeg = findExecutable([
            "\(resPath)/ffmpeg",
            "\(home)/.local/share/youtube-mp3/ffmpeg",
            "/opt/homebrew/bin/ffmpeg",
            "/usr/local/bin/ffmpeg",
        ])

        let jsRuntimeArg: String? = {
            if let deno = findExecutable([
                "\(resPath)/deno",
                "\(home)/.deno/bin/deno",
                "/opt/homebrew/bin/deno",
                "/usr/local/bin/deno",
            ]) {
                return "deno:\(deno)"
            }
            if let node = findExecutable([
                "\(resPath)/node",
                "/opt/homebrew/bin/node",
                "/usr/local/bin/node",
                "\(home)/.gemini/antigravity/bin/node",
                "\(home)/.nvm/current/bin/node",
            ]) {
                return "node:\(node)"
            }
            return nil
        }()

        let watchUrl = "https://www.youtube.com/watch?v=\(videoId)"
        // Download & transcode in an isolated staging folder and move atomically into cacheDir
        // ONLY after yt-dlp/ffmpeg finishes completely (prevents serving/uploading partial MP3s!).
        let stagingDir = cacheDir
            .appendingPathComponent(".staging", isDirectory: true)
            .appendingPathComponent("\(videoId)-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: stagingDir)
        }
        let outTemplate = stagingDir.appendingPathComponent("\(videoId).%(ext)s").path

        func hasLocalhostProxy(_ env: [String: String]) -> Bool {
            for key in ["http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"] {
                if let val = env[key]?.lowercased(),
                   val.contains("127.0.0.1") || val.contains("localhost") {
                    return true
                }
            }
            return false
        }

        func sanitizedEnvironment(stripProxy: Bool) -> [String: String] {
            var env = ProcessInfo.processInfo.environment
            if stripProxy {
                for key in [
                    "http_proxy", "https_proxy", "all_proxy",
                    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
                    "CURL_CA_BUNDLE", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE",
                ] {
                    env.removeValue(forKey: key)
                }
            }
            return env
        }

        func runYtDlp(useImpersonate: Bool, bypassProxy: Bool) -> (Int32, String) {
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: ytDlp)
            proc.environment = sanitizedEnvironment(stripProxy: bypassProxy)
            var args = ["--no-playlist", "--no-part", "--no-warnings"]
            if bypassProxy {
                args += ["--proxy", ""]
            }
            if useImpersonate {
                args += ["--impersonate", "chrome"]
            }
            if let jsrt = jsRuntimeArg {
                args += ["--js-runtimes", jsrt]
            }
            if let ff = ffmpeg {
                args += ["--ffmpeg-location", ff, "-x", "--audio-format", "mp3", "--audio-quality", "96K"]
            } else {
                args += ["-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio"]
            }
            args += ["-o", outTemplate, watchUrl]
            proc.arguments = args

            let errPipe = Pipe()
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = errPipe

            do {
                try proc.run()
                let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
                proc.waitUntilExit()
                let errStr = String(data: errData, encoding: .utf8) ?? ""
                return (proc.terminationStatus, errStr)
            } catch {
                return (-1, error.localizedDescription)
            }
        }

        let initialBypassProxy = hasLocalhostProxy(ProcessInfo.processInfo.environment)
        var (status, errStr) = runYtDlp(useImpersonate: true, bypassProxy: initialBypassProxy)
        if status != 0 && !initialBypassProxy {
            let lower = errStr.lowercased()
            if lower.contains("proxy") || lower.contains("certificate") || lower.contains("ssl") {
                (status, errStr) = runYtDlp(useImpersonate: true, bypassProxy: true)
            }
        }
        if status != 0 && (errStr.lowercased().contains("impersonate") || errStr.lowercased().contains("curl_cffi")) {
            (status, errStr) = runYtDlp(useImpersonate: false, bypassProxy: true)
        }

        if status != 0 {
            let tail = errStr.trimmingCharacters(in: .whitespacesAndNewlines).components(separatedBy: "\n").suffix(2).joined(separator: " ")
            sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": tail.isEmpty ? "yt-dlp falhou (\(status))" : tail])
            return
        }

        guard let staged = findCachedAudio(videoId, in: stagingDir) else {
            sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": "MP3 não encontrado no cache após download."])
            return
        }

        // Remove any previous cached extension for this videoId and promote atomically into cacheDir
        for ext in ["mp3", "m4a", "webm", "opus"] {
            let oldUrl = cacheDir.appendingPathComponent("\(videoId).\(ext)")
            try? FileManager.default.removeItem(at: oldUrl)
        }
        let finalUrl = cacheDir.appendingPathComponent(staged.filename)
        do {
            try FileManager.default.moveItem(at: staged.url, to: finalUrl)
        } catch {
            sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": "Falha ao finalizar MP3 no cache: \(error.localizedDescription)"])
            return
        }

        sendJson(fd, status: "200 OK", obj: [
            "ok": true,
            "cached": false,
            "filename": staged.filename,
            "sizeBytes": staged.size,
            "audioUrl": "/api/yt-cache/file/\(staged.filename)",
        ])
    }

    private func isValidSongStorageId(_ id: String) -> Bool {
        guard !id.isEmpty, id.count <= 96 else { return false }
        return id.unicodeScalars.allSatisfy {
            ($0 >= "a" && $0 <= "z") || ($0 >= "A" && $0 <= "Z") || ($0 >= "0" && $0 <= "9") || $0 == "_" || $0 == "-"
        }
    }

    private func findLocalAudioFile(for songId: String) -> URL? {
        guard let urls = try? FileManager.default.contentsOfDirectory(at: localAudioDir, includingPropertiesForKeys: nil) else {
            return nil
        }
        return urls.first { $0.deletingPathExtension().lastPathComponent == songId }
    }

    private func removeLocalAudioFiles(for songId: String) {
        guard let urls = try? FileManager.default.contentsOfDirectory(at: localAudioDir, includingPropertiesForKeys: nil) else {
            return
        }
        for u in urls where u.deletingPathExtension().lastPathComponent == songId {
            try? FileManager.default.removeItem(at: u)
        }
    }

    private func handleCompressAudioToMp3(_ fd: Int32, filename: String, body: Data) {
        guard !body.isEmpty else {
            sendResponse(fd, status: "400 Bad Request", contentType: "text/plain", body: Data("Empty body".utf8))
            return
        }
        let home = NSHomeDirectory()
        let resPath = Bundle.main.resourcePath ?? ""
        guard let ffmpeg = findExecutable([
            "\(resPath)/ffmpeg",
            "\(home)/.local/share/youtube-mp3/ffmpeg",
            "/opt/homebrew/bin/ffmpeg",
            "/usr/local/bin/ffmpeg",
        ]) else {
            sendResponse(fd, status: "503 Service Unavailable", contentType: "text/plain", body: Data("ffmpeg unavailable".utf8))
            return
        }
        let extRaw = URL(fileURLWithPath: filename).pathExtension.lowercased()
        let safeExt = extRaw.isEmpty ? "mp3" : extRaw.filter { $0.isLetter || $0.isNumber }
        let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("cifra-compress-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmpDir) }

        let inUrl = tmpDir.appendingPathComponent("input.\(safeExt.isEmpty ? "mp3" : safeExt)")
        let outUrl = tmpDir.appendingPathComponent("output.mp3")
        do {
            try body.write(to: inUrl)
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: ffmpeg)
            proc.arguments = [
                "-y", "-hide_banner", "-loglevel", "error",
                "-i", inUrl.path,
                "-vn", "-c:a", "libmp3lame", "-b:a", "96k",
                outUrl.path,
            ]
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = FileHandle.nullDevice
            try proc.run()
            proc.waitUntilExit()
            if proc.terminationStatus == 0,
               let outData = try? Data(contentsOf: outUrl),
               outData.count > 1024,
               outData.count < body.count {
                sendResponse(fd, status: "200 OK", contentType: "audio/mpeg", body: outData)
                return
            }
        } catch {
            // Fall through to 204 so client keeps original bytes cleanly
        }
        sendResponse(fd, status: "204 No Content", contentType: "text/plain", body: Data())
    }

    private func handleSaveLocalAudio(_ fd: Int32, songId: String, filename: String, body: Data) {
        guard isValidSongStorageId(songId), !body.isEmpty else {
            sendJson(fd, status: "400 Bad Request", obj: ["ok": false, "error": "Invalid songId or empty body"])
            return
        }
        let extRaw = URL(fileURLWithPath: filename).pathExtension.lowercased()
        let safeExt = extRaw.isEmpty ? "mp3" : extRaw.filter { $0.isLetter || $0.isNumber }
        removeLocalAudioFiles(for: songId)
        let dest = localAudioDir.appendingPathComponent("\(songId).\(safeExt.isEmpty ? "mp3" : safeExt)")
        do {
            try body.write(to: dest)
            sendJson(fd, status: "200 OK", obj: ["ok": true, "filename": dest.lastPathComponent])
        } catch {
            sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": error.localizedDescription])
        }
    }

    private func handleDeleteLocalAudio(_ fd: Int32, songId: String) {
        guard isValidSongStorageId(songId) else {
            sendJson(fd, status: "400 Bad Request", obj: ["ok": false])
            return
        }
        removeLocalAudioFiles(for: songId)
        sendJson(fd, status: "200 OK", obj: ["ok": true])
    }

    private func handleGetLocalAudio(_ fd: Int32, songId: String, method: String, rangeHeader: String?) {
        guard isValidSongStorageId(songId), let fileUrl = findLocalAudioFile(for: songId) else {
            sendResponse(fd, status: "404 Not Found", contentType: "text/plain", body: Data("Not Found".utf8))
            return
        }
        streamLocalFile(fd, fileUrl: fileUrl, method: method, rangeHeader: rangeHeader)
    }

    private func handleAudioFileStream(_ fd: Int32, filename: String, method: String, rangeHeader: String?) {
        let base = URL(fileURLWithPath: filename).lastPathComponent
        let parts = base.split(separator: ".", maxSplits: 1)
        let videoId = parts.count == 2 ? String(parts[0]) : ""
        guard parts.count == 2, isValidVideoId(videoId) else {
            sendResponse(fd, status: "400 Bad Request", contentType: "text/plain", body: Data("Invalid".utf8))
            return
        }
        downloadLock.lock()
        let downloading = activeDownloads.contains(videoId)
        downloadLock.unlock()
        if downloading {
            sendResponse(fd, status: "409 Conflict", contentType: "text/plain", body: Data("Audio download in progress".utf8))
            return
        }
        let fileUrl = cacheDir.appendingPathComponent(base)
        streamLocalFile(fd, fileUrl: fileUrl, method: method, rangeHeader: rangeHeader)
    }

    private func streamLocalFile(_ fd: Int32, fileUrl: URL, method: String, rangeHeader: String?) {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: fileUrl.path),
              let fileSize = attrs[.size] as? UInt64,
              let fh = try? FileHandle(forReadingFrom: fileUrl) else {
            sendResponse(fd, status: "404 Not Found", contentType: "text/plain", body: Data("Not Found".utf8))
            return
        }
        defer { try? fh.close() }

        let contentType = mimeType(for: fileUrl.pathExtension)
        var start: UInt64 = 0
        var end: UInt64 = fileSize > 0 ? fileSize - 1 : 0
        var isRange = false

        if let rh = rangeHeader, rh.hasPrefix("bytes=") {
            let spec = rh.dropFirst("bytes=".count).split(separator: ",").first ?? ""
            let bounds = spec.split(separator: "-", omittingEmptySubsequences: false)
            if bounds.count == 2 {
                start = UInt64(bounds[0]) ?? 0
                if let parsedEnd = UInt64(bounds[1]) {
                    end = min(parsedEnd, fileSize - 1)
                }
                if start >= fileSize || start > end {
                    let resp = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */\(fileSize)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    writeAll(fd, Data(resp.utf8))
                    return
                }
                isRange = true
            }
        }

        let chunkLen = end - start + 1
        var header = isRange ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n"
        header += "Content-Type: \(contentType)\r\n"
        header += "Content-Length: \(chunkLen)\r\n"
        header += "Accept-Ranges: bytes\r\n"
        if isRange {
            header += "Content-Range: bytes \(start)-\(end)/\(fileSize)\r\n"
        }
        header += "Access-Control-Allow-Origin: *\r\n"
        header += "Connection: close\r\n\r\n"
        writeAll(fd, Data(header.utf8))
        if method == "HEAD" { return }

        try? fh.seek(toOffset: start)
        var remaining = chunkLen
        while remaining > 0 {
            let toRead = Int(min(65536, remaining))
            let chunk = (try? fh.read(upToCount: toRead)) ?? Data()
            if chunk.isEmpty { break }
            writeAll(fd, chunk)
            remaining -= UInt64(chunk.count)
        }
    }

    // MARK: - oEmbed Proxy
    private func handleOembedProxy(_ fd: Int32, targetUrl: String) {
        guard (targetUrl.hasPrefix("https://www.youtube.com/oembed") || targetUrl.hasPrefix("https://open.spotify.com/oembed")),
              let url = URL(string: targetUrl) else {
            sendJson(fd, status: "400 Bad Request", obj: ["error": "Invalid URL"])
            return
        }
        let sem = DispatchSemaphore(value: 0)
        var resultData = Data()
        var statusCode = 500
        let task = URLSession.shared.dataTask(with: url) { data, resp, _ in
            if let http = resp as? HTTPURLResponse { statusCode = http.statusCode }
            if let d = data { resultData = d }
            sem.signal()
        }
        task.resume()
        _ = sem.wait(timeout: .now() + 8)
        if statusCode == 200 && !resultData.isEmpty {
            sendResponse(fd, status: "200 OK", contentType: "application/json; charset=utf-8", body: resultData)
        } else {
            sendJson(fd, status: "502 Bad Gateway", obj: ["error": "Metadata fetch failed"])
        }
    }

    // MARK: - In-App GitHub Releases Updater (macOS)
    private func cleanEnvWithoutLocalProxy() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        for key in [
            "http_proxy", "https_proxy", "all_proxy",
            "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
            "CURL_CA_BUNDLE", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE",
        ] {
            env.removeValue(forKey: key)
        }
        return env
    }

    private func handleAppUpdateCheck(_ fd: Int32) {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
        proc.environment = cleanEnvWithoutLocalProxy()
        proc.arguments = [
            "-sS",
            "-L",
            "--max-time", "12",
            "-w", "\n%{http_code}",
            "-H", "Accept: application/vnd.github+json",
            "-H", "User-Agent: Cifra-macOS-Updater",
            "https://api.github.com/repos/DanielZivko/Cifra/releases/latest",
        ]
        let outPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = FileHandle.nullDevice

        do {
            try proc.run()
            let data = outPipe.fileHandleForReading.readDataToEndOfFile()
            proc.waitUntilExit()
            guard let text = String(data: data, encoding: .utf8) else {
                sendJson(fd, status: "502 Bad Gateway", obj: ["error": "Resposta inválida do GitHub."])
                return
            }
            let lines = text.components(separatedBy: "\n")
            let codeStr = lines.last?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "502"
            let bodyStr = lines.dropLast().joined(separator: "\n")
            let code = Int(codeStr) ?? 502
            if code == 404 {
                sendResponse(fd, status: "404 Not Found", contentType: "application/json; charset=utf-8", body: Data(bodyStr.utf8))
            } else if code >= 200 && code < 300 {
                sendResponse(fd, status: "200 OK", contentType: "application/json; charset=utf-8", body: Data(bodyStr.utf8))
            } else {
                sendJson(fd, status: "502 Bad Gateway", obj: ["error": "GitHub retornou HTTP \(code)."])
            }
        } catch {
            sendJson(fd, status: "502 Bad Gateway", obj: ["error": error.localizedDescription])
        }
    }

    private func handleAppUpdateInstall(_ fd: Int32, body: Data) {
        guard let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
              let downloadUrl = (json["downloadUrl"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              (downloadUrl.hasPrefix("https://github.com/DanielZivko/Cifra/") ||
               downloadUrl.hasPrefix("https://objects.githubusercontent.com/")) else {
            sendJson(fd, status: "400 Bad Request", obj: ["ok": false, "error": "URL de atualização inválida."])
            return
        }

        let workDir = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("cifra-update-\(UUID().uuidString)", isDirectory: true)
        let zipPath = workDir.appendingPathComponent("Cifra-macOS.zip")
        let extractDir = workDir.appendingPathComponent("extracted", isDirectory: true)

        do {
            try FileManager.default.createDirectory(at: extractDir, withIntermediateDirectories: true)
        } catch {
            sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": error.localizedDescription])
            return
        }

        // 1. Download release zip from GitHub
        let dl = Process()
        dl.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
        dl.environment = cleanEnvWithoutLocalProxy()
        dl.arguments = ["-fsSL", "--max-time", "180", "-o", zipPath.path, downloadUrl]
        let dlErr = Pipe()
        dl.standardError = dlErr
        do {
            try dl.run()
            let errData = dlErr.fileHandleForReading.readDataToEndOfFile()
            dl.waitUntilExit()
            if dl.terminationStatus != 0 {
                let msg = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "Erro ao baixar pacote."
                sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": msg])
                return
            }
        } catch {
            sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": error.localizedDescription])
            return
        }

        // 2. Extract Cifra.app using ditto
        let unzip = Process()
        unzip.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        unzip.arguments = ["-xk", zipPath.path, extractDir.path]
        do {
            try unzip.run()
            unzip.waitUntilExit()
            if unzip.terminationStatus != 0 {
                sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": "Falha ao extrair atualização."])
                return
            }
        } catch {
            sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": error.localizedDescription])
            return
        }

        // 3. Locate extracted Cifra.app
        var foundApp: URL? = nil
        if let enumerator = FileManager.default.enumerator(at: extractDir, includingPropertiesForKeys: nil) {
            for case let fileUrl as URL in enumerator {
                if fileUrl.lastPathComponent == "Cifra.app" {
                    foundApp = fileUrl
                    break
                }
            }
        }
        guard let newAppUrl = foundApp else {
            sendJson(fd, status: "500 Internal Server Error", obj: ["ok": false, "error": "Cifra.app não encontrado no pacote baixado."])
            return
        }

        // 4. Replace /Applications/Cifra.app and relaunch via detached helper script
        let targetApp = Bundle.main.bundlePath.hasSuffix(".app") ? Bundle.main.bundlePath : "/Applications/Cifra.app"
        let helper = Process()
        helper.executableURL = URL(fileURLWithPath: "/bin/sh")
        helper.arguments = [
            "-c",
            "sleep 0.8 && rm -rf \"$2\" && cp -R \"$1\" \"$2\" && open -a \"$2\" && rm -rf \"$3\"",
            "_",
            newAppUrl.path,
            targetApp,
            workDir.path,
        ]
        try? helper.run()

        sendJson(fd, status: "200 OK", obj: [
            "ok": true,
            "message": "Atualização instalada! Reiniciando o Cifra...",
        ])

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
            NSApp.terminate(nil)
        }
    }

    // MARK: - Native macOS Export (NSSavePanel + Reveal in Finder)
    private func handleNativeExport(_ fd: Int32, filename: String, body: Data) {
        let cleanName = URL(fileURLWithPath: filename).lastPathComponent
        var savedPath: String? = nil

        DispatchQueue.main.sync {
            let panel = NSSavePanel()
            panel.title = "Exportar Cifra"
            panel.nameFieldStringValue = cleanName
            panel.canCreateDirectories = true
            if let downloads = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first {
                panel.directoryURL = downloads
            }
            NSApp.activate(ignoringOtherApps: true)
            if panel.runModal() == .OK, let dest = panel.url {
                do {
                    try body.write(to: dest)
                    savedPath = dest.path
                    NSWorkspace.shared.activateFileViewerSelecting([dest])
                } catch {
                    savedPath = nil
                }
            }
        }

        if let p = savedPath {
            sendJson(fd, status: "200 OK", obj: ["ok": true, "path": p])
        } else {
            sendJson(fd, status: "200 OK", obj: ["ok": false, "cancelled": true])
        }
    }
}

// MARK: - Native AppKit + WKWebView Host

final class CifraAppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var server: CifraLocalServer!

    func applicationDidFinishLaunching(_ notification: Notification) {
        signal(SIGPIPE, SIG_IGN)
        NSApp.setActivationPolicy(.regular)

        let webRoot: URL
        if let res = Bundle.main.resourceURL?.appendingPathComponent("web", isDirectory: true),
           FileManager.default.fileExists(atPath: res.appendingPathComponent("index.html").path) {
            webRoot = res
        } else {
            webRoot = URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("dist", isDirectory: true)
        }

        do {
            server = try CifraLocalServer(webRoot: webRoot)
            server.start()
        } catch {
            let alert = NSAlert()
            alert.messageText = "Erro ao iniciar servidor interno do Cifra"
            alert.informativeText = error.localizedDescription
            alert.runModal()
            NSApp.terminate(nil)
            return
        }

        setupMainMenu()

        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        let nativeFlag = WKUserScript(
            source: "window.__CIFRA_NATIVE_MAC__ = true;",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(nativeFlag)

        let rect = NSRect(x: 0, y: 0, width: 1380, height: 880)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Cifra"
        window.minSize = NSSize(width: 900, height: 640)
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(calibratedRed: 0.33, green: 0.33, blue: 0.33, alpha: 1.0)
        window.center()
        window.setFrameAutosaveName("CifraMainWindow")

        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")

        window.contentView?.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(webView)
        NSApp.activate(ignoringOtherApps: true)

        if let url = URL(string: "http://127.0.0.1:\(server.port)/") {
            webView.load(URLRequest(url: url))
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    // Automatically recover if macOS WKWebView's WebContent process terminates under media/RAM pressure
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    // Native macOS file picker for Local Audio (MP3/WAV) & Import MusicXML!
    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    // Open target="_blank" links (e.g. Spotify -> YouTube search) in default macOS browser
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    // Smart Edit Menu routing: native text editing inside <input>, Cifra sheet actions on chord grid!
    private func routeEditAction(_ action: String, fallbackSelector: Selector) {
        let js = """
        (function() {
          const el = document.activeElement;
          const isInput = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
          if (!isInput && typeof window.__cifraAction === 'function') {
            window.__cifraAction('\(action)');
            return 'handled';
          }
          return 'native';
        })();
        """
        webView.evaluateJavaScript(js) { res, _ in
            if (res as? String) == "native" {
                NSApp.sendAction(fallbackSelector, to: nil, from: nil)
            }
        }
    }

    @objc func handleUndo() { routeEditAction("undo", fallbackSelector: Selector(("undo:"))) }
    @objc func handleRedo() { routeEditAction("redo", fallbackSelector: Selector(("redo:"))) }
    @objc func handleCopy() { routeEditAction("copy", fallbackSelector: #selector(NSText.copy(_:))) }
    @objc func handlePaste() { routeEditAction("paste", fallbackSelector: #selector(NSText.paste(_:))) }
    @objc func handlePasteInsert() { routeEditAction("pasteInsert", fallbackSelector: #selector(NSText.paste(_:))) }
    @objc func handleSelectAll() { routeEditAction("selectAll", fallbackSelector: #selector(NSText.selectAll(_:))) }
    @objc func handleCut() { NSApp.sendAction(#selector(NSText.cut(_:)), to: nil, from: nil) }
    @objc func handleReload() { webView.reload() }

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        // App Menu
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Sobre o Cifra", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Ocultar Cifra", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "Ocultar Outros", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Encerrar Cifra", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        // Edit Menu (smart routing between inputs and chord sheet!)
        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "Editar")
        editMenu.addItem(withTitle: "Desfazer", action: #selector(handleUndo), keyEquivalent: "z")
        let redoItem = editMenu.addItem(withTitle: "Refazer", action: #selector(handleRedo), keyEquivalent: "z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Recortar", action: #selector(handleCut), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copiar", action: #selector(handleCopy), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Colar", action: #selector(handlePaste), keyEquivalent: "v")
        let pasteInsertItem = editMenu.addItem(withTitle: "Colar Inserindo", action: #selector(handlePasteInsert), keyEquivalent: "v")
        pasteInsertItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(withTitle: "Selecionar Tudo", action: #selector(handleSelectAll), keyEquivalent: "a")
        editItem.submenu = editMenu

        // Window Menu
        let winItem = NSMenuItem()
        mainMenu.addItem(winItem)
        let winMenu = NSMenu(title: "Janela")
        winMenu.addItem(withTitle: "Recarregar", action: #selector(handleReload), keyEquivalent: "r")
        winMenu.addItem(.separator())
        winMenu.addItem(withTitle: "Minimizar", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "Fechar Janela", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        winItem.submenu = winMenu

        NSApp.mainMenu = mainMenu
    }
}

let app = NSApplication.shared
let delegate = CifraAppDelegate()
app.delegate = delegate
app.run()
