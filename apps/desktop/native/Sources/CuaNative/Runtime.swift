// Bounded line I/O and cooperative termination independent of the AX executor.
import Foundation
import Dispatch
import Darwin

final class CancellationLatch: @unchecked Sendable {
    // Blocking AX calls and synchronous input loops also observe connection cancellation.
    private let lock = NSLock()
    private var cancelled = false
    func cancel() { lock.withLock { cancelled = true } }
    func check() throws {
        if Task.isCancelled || lock.withLock({ cancelled }) { throw NativeFailure(code: "NATIVE_CANCELLED", message: "Helper operation cancelled") }
    }
    var isCancelled: Bool { lock.withLock { cancelled } }
}

struct HelperConfiguration: Sendable {
    var maxRequestBytes = 1024 * 1024
    var maxResponseBytes = 32 * 1024 * 1024
    var axTimeoutSeconds: Float = 30
    var shutdownGraceSeconds: Double = 3
    var textEventIntervalSeconds: Double = 0.00025
    var maxClickHoldMs = 5000
    var timeoutSeconds: Double = 30
    var screenshotTimeoutSeconds: Double = 5
    init(arguments: [String]) throws {
        var index = 0
        while index < arguments.count {
            guard index + 1 < arguments.count else { throw RequestParameters.invalid("Missing value for \(arguments[index])") }
            let key = arguments[index]
            let text = arguments[index + 1]
            switch key {
            case "--max-click-hold-ms":
                guard let value = Int(text), (0...2147483647).contains(value) else {
                    throw RequestParameters.invalid("Maximum click hold must be a nonnegative integer within 2147483647 milliseconds")
                }
                maxClickHoldMs = value
            case "--max-request-bytes", "--max-response-bytes":
                guard let value = Int(text), value >= 1024, value < Int.max else { throw RequestParameters.invalid("\(key) must be a positive byte limit") }
                if key == "--max-request-bytes" { maxRequestBytes = value } else { maxResponseBytes = value }
            case "--ax-timeout-ms":
                guard let value = Float(text), value.isFinite, value > 0 else { throw RequestParameters.invalid("AX timeout must be positive") }
                axTimeoutSeconds = value / 1000
            case "--text-event-interval-ms":
                guard let value = Double(text), value.isFinite, (0...1000).contains(value) else {
                    throw RequestParameters.invalid("Text event interval must be between 0 and 1000 milliseconds")
                }
                textEventIntervalSeconds = value / 1000
            case "--shutdown-grace-ms":
                guard let value = Double(text), value.isFinite, value > 0 else { throw RequestParameters.invalid("Shutdown grace must be positive") }
                shutdownGraceSeconds = value / 1000
            case "--timeout-ms", "--screenshot-timeout-ms":
                guard let value = Double(text), value.isFinite, value > 0 else { throw RequestParameters.invalid("Operation timeout must be positive") }
                if key == "--timeout-ms" { timeoutSeconds = value / 1000 }
                else { screenshotTimeoutSeconds = value / 1000 }
            default: throw RequestParameters.invalid("Unknown helper option \(key)")
            }
            index += 2
        }
    }


}

final class JSONLInput: Sendable {
    // Buffer and reads belong exclusively to queue; stop state uses the shared latch.
    private let queue = DispatchQueue(label: "twilight.cua.stdio-input")
    private let cancellation: CancellationLatch
    private let limit: Int
    private let channel: NativeChannel
    init(limit: Int, cancellation: CancellationLatch, channel: NativeChannel) {
        self.limit = limit; self.cancellation = cancellation; self.channel = channel
    }
    func start(onFrame: @escaping @Sendable (Data) -> Void, onEOF: @escaping @Sendable () -> Void,
               onFailure: @escaping @Sendable (NativeFailure) -> Void) {
        queue.async {
            var buffer = Data()
            do {
                while !self.cancellation.isCancelled {
                    if let newline = buffer.firstIndex(of: 10) {
                        let frame = Data(buffer[..<newline])
                        buffer.removeSubrange(...newline)
                        guard frame.count + 1 <= self.limit else { throw NativeFailure(code: "NATIVE_REQUEST_LIMIT", message: "Request exceeded helper byte limit") }
                        onFrame(frame)
                        continue
                    }
                    guard buffer.count <= self.limit else { throw NativeFailure(code: "NATIVE_REQUEST_LIMIT", message: "Request exceeded helper byte limit") }
                    // POSIX read returns available stdin bytes without waiting for full capacity.
                    var chunk = [UInt8](repeating: 0, count: min(65536, self.limit + 1 - buffer.count))
                    let count = try chunk.withUnsafeMutableBytes { try self.channel.read(into: $0) }
                    if count == 0 {
                        if !buffer.isEmpty { onFrame(buffer) }
                        onEOF()
                        return
                    }
                    buffer.append(contentsOf: chunk.prefix(count))
                }
            } catch let error as NativeFailure { onFailure(error) }
            catch { onFailure(NativeFailure(code: "NATIVE_IO", message: "Reading helper stdin failed: \(error.localizedDescription)")) }
        }
    }
    func stop() { channel.stopReading() }
}

final class JSONLWriter: Sendable {
    private let queue = DispatchQueue(label: "twilight.cua.stdio-output")
    let limit: Int
    private let channel: NativeChannel
    private let writeTimeout: Double
    init(limit: Int, channel: NativeChannel, writeTimeout: Double) {
        self.limit = limit; self.channel = channel; self.writeTimeout = writeTimeout
    }

    func diagnostic(_ value: JSONValue) {
        queue.async { [self] in
            // The operation reply owns transport failures; diagnostics remain best effort.
            try? send(value)
        }
    }

    private func send(_ value: JSONValue) throws {
        try channel.write(encodeFrame(value), timeout: writeTimeout)
    }
    private func encodeFrame(_ value: JSONValue) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        var frame = try encoder.encode(value)
        frame.append(10)
        guard frame.count <= limit else { throw NativeFailure(code: "NATIVE_RESPONSE_LIMIT", message: "Reply exceeded helper byte limit") }
        return frame
    }
    func write(_ response: JSONValue, trace: ScreenshotTrace? = nil) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            queue.async {
                do {
                    func mark(_ stage: String) {
                        guard let trace else { return }
                        try? self.send(trace.diagnosticValue(stage))
                    }
                    mark("response.encode.begin")
                    let frame = try self.encodeFrame(response)
                    mark("response.encode.end")
                    mark("response.write.begin")
                    try self.channel.write(frame, timeout: self.writeTimeout)
                    mark("response.write.end")
                    continuation.resume()
                } catch let error as NativeFailure { continuation.resume(throwing: error) }
                catch { continuation.resume(throwing: NativeFailure(code: "NATIVE_IO", message: "Encoding or writing helper reply failed")) }
            }
        }
    }
}
