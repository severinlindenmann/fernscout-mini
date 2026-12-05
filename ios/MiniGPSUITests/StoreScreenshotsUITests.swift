import XCTest

/// App Store screenshots: set up, confirm the server, status after the first upload, about. Same needs as the
/// pairing test (a running server and `TEST_RUNNER_SETUP_LINK` with a test key only), same scheme. Run it on a
/// 6.9-inch simulator with a fixed status bar and a simulated route; the screenshots are the test's attachments.
/// Run: see README "App Store screenshots".
@available(iOS 16.4, *)
final class StoreScreenshotsUITests: XCTestCase {
    func testStoreScreenshots() throws {
        let link = try XCTUnwrap(ProcessInfo.processInfo.environment["SETUP_LINK"].flatMap(URL.init(string:)),
                                 "no SETUP_LINK")
        let app = XCUIApplication()
        app.launchArguments = ["-uploadInterval", "5"]
        app.launch()

        // Start from the setup screen.
        if app.tabBars.buttons["About"].waitForExistence(timeout: 3) {
            app.tabBars.buttons["About"].tap()
            app.buttons["Forget this server"].tap()
            app.buttons["Forget and stop recording"].tap()
        }
        XCTAssertTrue(app.navigationBars["Set up"].waitForExistence(timeout: 10), "no setup screen")
        attach(app, "1-setup")

        app.open(link)
        // iOS may first ask "Open in Mini GPS?"; answer it so the shot shows only the app's own confirmation.
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        if springboard.buttons["Open"].waitForExistence(timeout: 3) { springboard.buttons["Open"].tap() }
        if app.buttons["Open"].exists { app.buttons["Open"].tap() }
        let use = app.alerts.buttons["Use this server"]
        XCTAssertTrue(use.waitForExistence(timeout: 10), "no confirmation for the link")
        sleep(1)
        attach(app, "2-confirm")
        use.tap()

        XCTAssertTrue(app.tabBars.buttons["Status"].waitForExistence(timeout: 10), "not paired")
        let sent = app.staticTexts.containing(NSPredicate(format: "label CONTAINS ' point'")).matching(
            NSPredicate(format: "label CONTAINS '·'")).firstMatch
        XCTAssertTrue(sent.waitForExistence(timeout: 120), "no upload within 2 minutes")
        attach(app, "3-status")

        app.tabBars.buttons["About"].tap()
        XCTAssertTrue(app.navigationBars["About"].waitForExistence(timeout: 5))
        attach(app, "4-about")
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }
}
