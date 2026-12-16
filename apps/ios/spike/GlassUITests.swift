import XCTest

// Drives the spike with real touches. Shots go to $SHOTS (passed as TEST_RUNNER_SHOTS).
final class GlassUITests: XCTestCase {
    let app = XCUIApplication()
    let dir = ProcessInfo.processInfo.environment["SHOTS"] ?? "/tmp"

    func shot(_ name: String) {
        sleep(2) // let the bar animation settle
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(dir)/\(name).png"))
        let s = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'ticks' OR label BEGINSWITH 'inset' OR label BEGINSWITH 'native'")).allElementsBoundByIndex.map(\.label)
        print("STATUS \(name): \(s)")
    }

    func testFlow() {
        app.launch()
        sleep(3)
        shot("1-top")
        app.swipeUp(velocity: .slow); app.swipeUp(velocity: .slow)
        shot("2-swiped-up")
        app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast)
        shot("3-swiped-down")
        // state to prove no reload
        let field = app.textFields["field"]
        if field.waitForExistence(timeout: 3) { field.tap(); field.typeText("kept"); shot("3b-keyboard") }
        field.typeText("\n")
        app.swipeUp(velocity: .slow); app.swipeUp(velocity: .slow); app.swipeUp(velocity: .slow)
        app.swipeDown(velocity: .fast) // bar back to full, page still scrolled
        shot("4a-scrolled-before-switch")
        // a scroll-up part-way down the page did not re-expand the bar; tapping the round tab button does
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.13, dy: 0.94)).tap()
        shot("4a2-expanded-by-tap")
        app.tabBars.buttons["Series"].tap()
        shot("4b-series")
        app.swipeUp(velocity: .slow); app.swipeUp(velocity: .slow)
        shot("4c-series-shrunk")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.13, dy: 0.94)).tap()
        shot("4c2-series-full-again")
        app.tabBars.buttons["Library"].tap()
        shot("4d-back-library")
        for _ in 0..<12 { app.swipeUp(velocity: .fast) }
        shot("5a-bottom-shrunk")
        app.swipeDown(velocity: .fast)
        shot("5b-bottom-full")
        for _ in 0..<12 { app.swipeDown(velocity: .fast) }
        app.buttons["Hide bar"].firstMatch.tap()
        shot("6a-hidden")
        app.buttons["Show bar"].firstMatch.tap()
        shot("6b-shown")
    }
}
