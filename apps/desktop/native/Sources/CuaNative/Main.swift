import AppKit
import Foundation
import Darwin

final class NativeSignals {
    private var sources: [DispatchSourceSignal] = []
    init(onSignal: @escaping @Sendable () -> Void) {
        for number in [SIGTERM, SIGINT] {
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .global(qos: .userInitiated))
            source.setEventHandler(handler: onSignal)
            source.resume()
            sources.append(source)
        }
    }
    deinit { sources.forEach { $0.cancel() } }
}

@main enum CuaNativeMain {
    @MainActor static func main() {
        do {
            let configuration = try HelperConfiguration(arguments: Array(CommandLine.arguments.dropFirst()))
            let app = NSApplication.shared
            app.setActivationPolicy(.prohibited)
            let channel = NativeChannel()
            let cancellation = CancellationLatch()
            let coordinator = RequestCoordinator(configuration: configuration, capture: WindowCapture(), channel: channel,
                cancellation: cancellation, scheduler: RequestScheduler(),
                writer: JSONLWriter(limit: configuration.maxResponseBytes, channel: channel, writeTimeout: 5),
                permissions: SystemPermissions(), onClose: { exit(0) },
                onFatal: { _, grace in
                    cancellation.cancel()
                    DispatchQueue.global().asyncAfter(deadline: .now() + grace) { _exit(1) }
                })
            let signals = NativeSignals {
                cancellation.cancel()
                Task { @MainActor in coordinator.close() }
                DispatchQueue.global().asyncAfter(deadline: .now() + 6) { _exit(1) }
            }
            coordinator.start()
            withExtendedLifetime((coordinator, signals)) { app.run() }
        } catch {
            fputs("Native helper startup failed: \(error)\n", stderr)
            exit(1)
        }
    }
}
