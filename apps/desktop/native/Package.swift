// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "TwilightCUANative",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "twilight-cua-native", targets: ["CuaNative"])],
    targets: [.executableTarget(name: "CuaNative")],
    swiftLanguageModes: [.v6]
)
