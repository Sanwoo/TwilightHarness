// B12 owns this process. No detached daemon, socket listener or native state survives exit.
import Foundation
import Darwin

final class NativeChannel: @unchecked Sendable {
    private let lock = NSLock()
    private var stopped = false
    init() {
        signal(SIGPIPE, SIG_IGN)
        let flags = fcntl(STDOUT_FILENO, F_GETFL, 0)
        _ = fcntl(STDOUT_FILENO, F_SETFL, flags | O_NONBLOCK)
    }
    func read(into bytes: UnsafeMutableRawBufferPointer) throws -> Int {
        while true {
            if lock.withLock({ stopped }) { return 0 }
            let count = Darwin.read(STDIN_FILENO, bytes.baseAddress, bytes.count)
            if count < 0 && errno == EINTR { continue }
            guard count >= 0 else { throw NativeFailure(code: "NATIVE_IO", message: "Reading native stdin failed") }
            return count
        }
    }
    func write(_ data: Data, timeout: Double) throws {
        let started = DispatchTime.now().uptimeNanoseconds
        try data.withUnsafeBytes { bytes in
            var offset = 0
            while offset < bytes.count {
                guard !lock.withLock({ stopped }) else { throw NativeFailure(code: "NATIVE_IO", message: "Native output closed") }
                let count = Darwin.write(STDOUT_FILENO, bytes.baseAddress!.advanced(by: offset), bytes.count - offset)
                if count < 0 && errno == EINTR { continue }
                if count > 0 { offset += count; continue }
                guard count < 0, errno == EAGAIN || errno == EWOULDBLOCK else { throw NativeFailure(code: "NATIVE_IO", message: "Writing native stdout failed") }
                let remaining = timeout - Double(DispatchTime.now().uptimeNanoseconds - started) / 1_000_000_000
                guard remaining > 0 else { throw NativeFailure(code: "NATIVE_IO", message: "Native output timed out") }
                var item = pollfd(fd: STDOUT_FILENO, events: Int16(POLLOUT), revents: 0)
                let ready = poll(&item, 1, Int32(min(remaining * 1000, Double(Int32.max)).rounded(.up)))
                if ready < 0 && errno == EINTR { continue }
                guard ready > 0 else { throw NativeFailure(code: "NATIVE_IO", message: "Native output timed out") }
            }
        }
    }
    func stopReading() { lock.withLock { stopped = true } }
    func shutdown() { stopReading() }
}
