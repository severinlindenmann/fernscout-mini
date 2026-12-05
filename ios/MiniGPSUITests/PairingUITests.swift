import XCTest

/// The pairing walk a person does after scanning the setup code: the link opens the app, they confirm the
/// server, and the first point goes out. Needs a running server and its setup link, so it lives in its own
/// scheme (MiniGPSPairing) and fails without `TEST_RUNNER_SETUP_LINK` (xcodebuild drops the prefix).
/// Only ever a test key: the link ends up in the test log.
/// Run: see README "Pairing UI test".
@available(iOS 16.4, *)
final class PairingUITests: XCTestCase {
    func testLinkConfirmThenFirstUpload() throws {
        let link = try XCTUnwrap(ProcessInfo.processInfo.environment["SETUP_LINK"].flatMap(URL.init(string:)),
                                 "no SETUP_LINK")
        let app = XCUIApplication()
        app.launchArguments = ["-uploadInterval", "5"]
        app.launch()

        app.open(link)
        let use = app.alerts.buttons["Use this server"]
        XCTAssertTrue(use.waitForExistence(timeout: 10), "no confirmation for the link")
        attach(app, "1-confirm")
        use.tap()

        XCTAssertTrue(app.tabBars.buttons["Status"].waitForExistence(timeout: 10), "not paired")
        let sent = app.staticTexts.containing(NSPredicate(format: "label CONTAINS ' point'")).matching(
            NSPredicate(format: "label CONTAINS '·'")).firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 120), "no upload within 2 minutes")
        attach(app, "2-first-upload")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
