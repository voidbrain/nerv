import XCTest
import ServiceManagement
@testable import NervMenuBar
private final class MemoryCheckpoint: CheckpointStorage {
    var checkpoint: InboxCheckpoint?
    var fail = false
    func load(_ runtime: String) throws -> InboxCheckpoint? { checkpoint }
    func save(_ runtime: String, _ value: InboxCheckpoint) throws { if fail { throw NativeEventError.checkpoint }; checkpoint = value }
}
private final class FakeNotifications: NotificationSink {
    var existing: Set<String> = []
    var delivered: [String] = []
    var bodies: [String] = []
    var fail = false
    func existingIdentifiers() async -> Set<String> { existing }
    func deliver(identifier: String, body: String) async throws { if fail { throw NativeEventError.denied }; delivered.append(identifier); bodies.append(body); existing.insert(identifier) }
}
final class NotificationTests: XCTestCase {
    let runtime = UUID().uuidString
    func page(_ id: String) -> InboxPage { InboxPage(items: [InboxEntry(sequence: 1, id: id, message: "Rinnovare assicurazione", created: "2030-01-01T00:00:00Z")], head: InboxCheckpoint(sequence: 1, id: id), next: InboxCheckpoint(sequence: 1, id: id), reset: false) }
    func testRestartAndOSReconciliationAvoidKnownDuplicates() async throws {
        let storage = MemoryCheckpoint(), sink = FakeNotifications(), id = UUID().uuidString
        let engine = NotificationEngine(storage: storage)
        try engine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        sink.existing.insert(NotificationEngine.identifier(runtime: runtime, delivery: id))
        _ = try await engine.consume(runtime: runtime, page: page(id), sink: sink)
        XCTAssertTrue(sink.delivered.isEmpty)
        let restored = NotificationEngine(storage: storage)
        XCTAssertEqual(try restored.checkpoint(runtime).sequence, 1)
    }
    // F-249-T02: what NERV holds below the owner's level, and the Telegram digest that tells it, show no banner.
    func testHeldNoticesAndTheDigestShowNoBanner() async throws {
        let storage = MemoryCheckpoint(), sink = FakeNotifications(), ids = (0..<3).map { _ in UUID().uuidString }
        let engine = NotificationEngine(storage: storage)
        try engine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        let long = String(repeating: "x", count: 3000)
        let json = """
        {"items":[
          {"sequence":1,"id":"\(ids[0])","message":"info job","created":"2030-01-01T00:00:00Z","kind":"coding_job","held":true},
          {"sequence":2,"id":"\(ids[1])","message":"\(long)","created":"2030-01-01T00:00:00Z","kind":"brief","digest":true},
          {"sequence":3,"id":"\(ids[2])","message":"important","created":"2030-01-01T00:00:00Z","kind":"brief"}],
         "head":{"sequence":3,"id":"\(ids[2])"},"next":{"sequence":3,"id":"\(ids[2])"},"reset":false}
        """
        let page = try JSONDecoder().decode(InboxPage.self, from: Data(json.utf8))
        _ = try await engine.consume(runtime: runtime, page: page, sink: sink)
        XCTAssertEqual(sink.bodies, ["important"])
        XCTAssertEqual(storage.checkpoint?.sequence, 3)
    }
    func testOSFailureDoesNotAdvanceCheckpoint() async throws {
        let storage = MemoryCheckpoint(), sink = FakeNotifications(), id = UUID().uuidString
        let engine = NotificationEngine(storage: storage); try engine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil)); sink.fail = true
        do { _ = try await engine.consume(runtime: runtime, page: page(id), sink: sink); XCTFail("OS error ignored") } catch { }
        XCTAssertEqual(storage.checkpoint?.sequence, 0)
        sink.fail = false; _ = try await engine.consume(runtime: runtime, page: page(id), sink: sink)
        XCTAssertEqual(storage.checkpoint?.sequence, 1); XCTAssertEqual(sink.delivered.count, 1)
    }
    func testCrashAfterOSAcceptanceReconcilesBeforeRetry() async throws {
        let storage = MemoryCheckpoint(), sink = FakeNotifications(), id = UUID().uuidString
        let engine = NotificationEngine(storage: storage); try engine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil)); storage.fail = true
        do { _ = try await engine.consume(runtime: runtime, page: page(id), sink: sink); XCTFail("Checkpoint write failure ignored") } catch { }
        XCTAssertEqual(sink.delivered.count, 1); storage.fail = false
        _ = try await NotificationEngine(storage: storage).consume(runtime: runtime, page: page(id), sink: sink)
        XCTAssertEqual(sink.delivered.count, 1); XCTAssertEqual(storage.checkpoint?.sequence, 1)
    }
    func testChangedHistoryResetsWithoutReplayingOldMessages() async throws {
        let storage = MemoryCheckpoint(), sink = FakeNotifications()
        let engine = NotificationEngine(storage: storage); try engine.baseline(runtime, head: InboxCheckpoint(sequence: 12, id: UUID().uuidString))
        let head = InboxCheckpoint(sequence: 2, id: UUID().uuidString)
        let reset = try await engine.consume(runtime: runtime, page: InboxPage(items: [], head: head, next: head, reset: true), sink: sink)
        XCTAssertTrue(reset); XCTAssertEqual(storage.checkpoint, head); XCTAssertTrue(sink.delivered.isEmpty)
    }
    func testMalformedPageNeverPartiallyPosts() async throws {
        let storage = MemoryCheckpoint(), sink = FakeNotifications(), id = UUID().uuidString
        let engine = NotificationEngine(storage: storage); try engine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        let bad = InboxPage(items: [InboxEntry(sequence: 1, id: id, message: "first", created: "x"), InboxEntry(sequence: 0, id: UUID().uuidString, message: "out of order", created: "x")], head: InboxCheckpoint(sequence: 2, id: UUID().uuidString), next: InboxCheckpoint(sequence: 0, id: nil), reset: false)
        do { _ = try await engine.consume(runtime: runtime, page: bad, sink: sink); XCTFail("Malformed sequence accepted") } catch { }
        XCTAssertTrue(sink.delivered.isEmpty); XCTAssertEqual(storage.checkpoint?.sequence, 0)
    }
    func testPrivateAtomicCheckpointSurvivesNewStoreAndRejectsCorruption() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent("state.json"), value = InboxCheckpoint(sequence: 3, id: UUID().uuidString)
        try CheckpointFile(file: file).save(runtime, value)
        XCTAssertEqual(try CheckpointFile(file: file).load(runtime), value)
        XCTAssertEqual((try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? NSNumber)?.intValue, 0o600)
        try Data("invalid".utf8).write(to: file)
        XCTAssertThrowsError(try CheckpointFile(file: file).load(runtime))
    }
    func testServiceControlsMustMatchPairedRuntimeDirectory() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let agents = directory.appendingPathComponent("Library/LaunchAgents")
        try FileManager.default.createDirectory(at: agents, withIntermediateDirectories: true)
        let data = try PropertyListSerialization.data(fromPropertyList: ["Label":"io.nodo.agent", "EnvironmentVariables":["NODO_HOME":directory.path + "/data"]], format: .xml, options: 0)
        try data.write(to: agents.appendingPathComponent("io.nodo.agent.plist"))
        let control = UserServiceController(uid: 501, home: directory.path)
        XCTAssertTrue(control.matches(home: directory.path + "/data"))
        XCTAssertFalse(control.matches(home: directory.path + "/another-runtime"))
        XCTAssertFalse(control.matches(home: nil))
        XCTAssertEqual(LaunchAgentCommand.installedLabel(home: directory.path), "io.nodo.agent", "pre-rename service still controlled")
        let current = try PropertyListSerialization.data(fromPropertyList: ["Label":"io.nerv.agent", "EnvironmentVariables":["NERV_HOME":directory.path + "/nerv"]], format: .xml, options: 0)
        try current.write(to: agents.appendingPathComponent("io.nerv.agent.plist"))
        XCTAssertEqual(LaunchAgentCommand.installedLabel(home: directory.path), "io.nerv.agent")
        XCTAssertTrue(control.matches(home: directory.path + "/nerv"))
        XCTAssertFalse(control.matches(home: directory.path + "/data"))
    }
    func testLoginApprovalIsNotClaimedEnabledAndCommandsAreFixed() throws {
        XCTAssertEqual(SystemLoginItem.state(for: .requiresApproval), .requiresApproval)
        XCTAssertEqual(SystemLoginItem.state(for: .notFound), .unavailable)
        XCTAssertEqual(try LaunchAgentCommand.make(.stop, uid: 501, home: "/Users/test").arguments, ["bootout", "gui/501/io.nerv.agent"])
        XCTAssertEqual(try LaunchAgentCommand.make(.start, uid: 501, home: "/Users/test").arguments, ["bootstrap", "gui/501", "/Users/test/Library/LaunchAgents/io.nerv.agent.plist"])
        XCTAssertEqual(try LaunchAgentCommand.make(.stop, uid: 501, home: "/Users/test", label: "io.nodo.agent").arguments, ["bootout", "gui/501/io.nodo.agent"])
        XCTAssertThrowsError(try LaunchAgentCommand.make(.stop, uid: 501, home: "/Users/test", label: "io.evil.agent"))
        XCTAssertThrowsError(try LaunchAgentCommand.make(.start, uid: 501, home: "relative"))
    }
    func testStopWaitsBoundedForLaunchctlUnloadAndPollRefreshesServiceState() async throws {
        final class DelayedUnloadRunner: ServiceCommandRunning, @unchecked Sendable {
            var bootoutCalled = false
            var statusCallsAfterBootout = 0
            func run(_ command: LaunchAgentCommand) async throws -> Int32 {
                if command.arguments.first == "bootout" {
                    bootoutCalled = true
                    return 0
                }
                if command.arguments.first == "print" {
                    if !bootoutCalled { return 0 }
                    statusCallsAfterBootout += 1
                    return statusCallsAfterBootout <= 2 ? 0 : 1
                }
                return 0
            }
        }
        let runner = DelayedUnloadRunner()
        let controller = UserServiceController(runner: runner, uid: 501, home: "/Users/test")
        try await controller.stop()
        let stillLoaded = try await controller.loaded()
        XCTAssertFalse(stillLoaded, "stop() must wait until launchctl reports service unloaded")
        XCTAssertGreaterThanOrEqual(runner.statusCallsAfterBootout, 3)

        let model = await MainActor.run { Companion() }
        await MainActor.run {
            model.service = controller
            model.serviceLoaded = true
        }
        await model.pollOnce()
        let reloaded = await MainActor.run { model.serviceLoaded }
        XCTAssertFalse(reloaded, "periodic poll must re-read serviceLoaded so Start becomes enabled")
    }
}


extension NotificationTests {
    func approvalPage(pending: Bool = true, expires: String = "2030-01-01T01:00:00Z") -> InboxPage {
        let id = UUID().uuidString
        return InboxPage(items: [InboxEntry(sequence: 1, id: id, message: "Approval needs review. Open NERV to check its current status.", created: "2030-01-01T00:00:00Z", kind: "approval", approval: ApprovalNotice(id: UUID().uuidString, expires: expires, pending: pending))], head: InboxCheckpoint(sequence: 1, id: id), next: InboxCheckpoint(sequence: 1, id: id), reset: false)
    }
    func testApprovalDeliveryAndRestartUseExistingDurableCheckpoint() async throws {
        let storage = MemoryCheckpoint(), sink = FakeNotifications(), page = approvalPage()
        let engine = NotificationEngine(storage: storage)
        try engine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        let now = NativeApproval.date("2030-01-01T00:30:00Z")!
        _ = try await engine.consume(runtime: runtime, page: page, sink: sink, clock: { now })
        XCTAssertEqual(sink.delivered.count, 1)
        XCTAssertEqual(try NotificationEngine(storage: storage).checkpoint(runtime), page.next)
    }
    func testSettledOrExpiredApprovalsAdvanceWithoutNotifying() async throws {
        let now = NativeApproval.date("2030-01-01T01:00:00Z")!
        for page in [approvalPage(pending: false, expires: "2030-01-01T02:00:00Z"), approvalPage()] {
            let storage = MemoryCheckpoint(), sink = FakeNotifications()
            let consumer = NotificationEngine(storage: storage)
            try consumer.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
            _ = try await consumer.consume(runtime: runtime, page: page, sink: sink, clock: { now })
            XCTAssertTrue(sink.delivered.isEmpty)
            XCTAssertEqual(storage.checkpoint, page.next)
        }
    }
    // B-543: one item the app cannot use is skipped; before, it stopped every later notification.
    func testMalformedApprovalMetadataIsSkippedAndTheRestGoesOn() async throws {
        let (sink, storage) = try await consumed([
            InboxEntry(sequence: 1, id: UUID().uuidString, message: "No approval data", created: "x", kind: "approval"),
            InboxEntry(sequence: 2, id: UUID().uuidString, message: "Bad identity", created: "x", kind: "approval", approval: ApprovalNotice(id: "x", expires: "2030-01-01T01:00:00Z", pending: true)),
            InboxEntry(sequence: 3, id: UUID().uuidString, message: "Bad date", created: "x", kind: "approval", approval: ApprovalNotice(id: UUID().uuidString, expires: "soon", pending: true)),
            InboxEntry(sequence: 4, id: UUID().uuidString, message: "after", created: "x", kind: "brief")])
        XCTAssertEqual(sink.bodies, ["after"])
        XCTAssertEqual(storage.checkpoint?.sequence, 4)
    }
}

extension NotificationTests {
    func testApprovalNoticeUsesItalianSystemCopyWithoutChangingUserMessages() async throws {
        let storage = MemoryCheckpoint(), sink = FakeNotifications()
        let consumer = NotificationEngine(storage: storage)
        try consumer.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        let now = NativeApproval.date("2030-01-01T00:30:00Z")!
        _ = try await consumer.consume(runtime: runtime, page: approvalPage(), sink: sink, language: "it", clock: { now })
        XCTAssertEqual(sink.bodies, ["È stata richiesta una revisione. Apri NERV per controllare lo stato attuale."])
    }
}

extension NotificationTests {
    func testDuplicateApprovalIdentityIsShownOnce() async throws {
        let storage = MemoryCheckpoint(), sink = FakeNotifications()
        let engine = NotificationEngine(storage: storage), first = approvalPage().items[0], secondID = UUID().uuidString
        try engine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        let page = InboxPage(items: [first, InboxEntry(sequence: 2, id: secondID, message: first.message, created: first.created, kind: "approval", approval: first.approval)], head: InboxCheckpoint(sequence: 2, id: secondID), next: InboxCheckpoint(sequence: 2, id: secondID), reset: false)
        let now = NativeApproval.date("2030-01-01T00:30:00Z")!
        _ = try await engine.consume(runtime: runtime, page: page, sink: sink, clock: { now })
        XCTAssertEqual(sink.delivered.count, 1); XCTAssertEqual(storage.checkpoint?.sequence, 2)
    }
}

/// B-543: every kind the inbox feed holds, and what the app shows for it. Invented texts.
extension NotificationTests {
    private func consumed(_ items: [InboxEntry]) async throws -> (FakeNotifications, MemoryCheckpoint) {
        let storage = MemoryCheckpoint(), sink = FakeNotifications(), engine = NotificationEngine(storage: storage)
        try engine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        let last = InboxCheckpoint(sequence: items.last!.sequence, id: items.last!.id)
        _ = try await engine.consume(runtime: runtime, page: InboxPage(items: items, head: last, next: last, reset: false), sink: sink)
        return (sink, storage)
    }
    private func shows(_ kind: String, id: String = UUID().uuidString) async throws -> Bool {
        let (sink, storage) = try await consumed([
            InboxEntry(sequence: 1, id: id, message: "notice", created: "x", kind: kind),
            InboxEntry(sequence: 2, id: UUID().uuidString, message: "after", created: "x", kind: "brief")])
        XCTAssertEqual(sink.bodies.last, "after")
        XCTAssertEqual(storage.checkpoint?.sequence, 2)
        return sink.bodies.first == "notice"
    }
    func testAlertWithItsOwnIdIsShown() async throws {
        let shown = try await shows("alert", id: "alert-" + String(repeating: "0a", count: 20)); XCTAssertTrue(shown)
    }
    func testCodingJobIsShown() async throws { let shown = try await shows("coding_job"); XCTAssertTrue(shown) }
    func testBatteryCheckIsShown() async throws { let shown = try await shows("battery_resistance"); XCTAssertTrue(shown) }
    func testUnknownKindIsShown() async throws { let shown = try await shows("a_later_kind"); XCTAssertTrue(shown) }
    func testInboxOnlyAlertIsSilent() async throws {
        let shown = try await shows("alert_inbox", id: "alert-" + String(repeating: "0a", count: 20)); XCTAssertFalse(shown)
    }
    func testInboxOnlyBriefIsSilent() async throws { let shown = try await shows("brief_inbox"); XCTAssertFalse(shown) }
    func testAlertAsTheLastItemKeepsItsPositionInTheFile() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("state.json")
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let value = InboxCheckpoint(sequence: 1, id: "alert-" + String(repeating: "0a", count: 20))
        try CheckpointFile(file: file).save(runtime, value)
        XCTAssertEqual(try CheckpointFile(file: file).load(runtime), value)
    }
    func testLongTextIsCutForTheBanner() async throws {
        let (sink, storage) = try await consumed([InboxEntry(sequence: 1, id: UUID().uuidString, message: String(repeating: "é", count: 3000), created: "x", kind: "brief")])
        XCTAssertEqual(sink.bodies, [String(repeating: "é", count: 499) + "…"])
        XCTAssertEqual(storage.checkpoint?.sequence, 1)
    }
    func testSkippedItemIsLoggedWithoutItsText() async throws {
        let storage = MemoryCheckpoint(), id = UUID().uuidString
        var logged: [String] = []
        let engine = NotificationEngine(storage: storage, log: { logged.append($0) })
        try engine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        let last = InboxCheckpoint(sequence: 1, id: id)
        let page = InboxPage(items: [InboxEntry(sequence: 1, id: id, message: "private text", created: "x", kind: "approval")], head: last, next: last, reset: false)
        _ = try await engine.consume(runtime: runtime, page: page, sink: FakeNotifications())
        XCTAssertEqual(logged, ["Inbox item 1 skipped: its approval data is missing, not valid or repeated."])
    }
    func testAnIdThatWouldChangeTheRequestIsRefused() {
        for id in ["", "a&limit=20", "a/../b", "a b", "a\n", String(repeating: "a", count: 65)] { XCTAssertFalse(InboxCheckpoint(sequence: 1, id: id).valid, id) }
    }
}

extension FakeNotifications: NotificationCenterSink {
    func allowed() async -> Bool { true }
    func requestPermission() async throws -> Bool { true }
}
/// B-543-T04: what the app reads in one refresh; a part it rejects never holds back the banners. Invented data.
extension NotificationTests {
    private static let reminders = #"[{"id":"r1","title":"Water the plants","due":"2030-01-01T09:00:00Z"}]"#
    @MainActor private func refreshed(reminders: String = NotificationTests.reminders, approvals: String) async throws -> (Companion, FakeNotifications) {
        let model = Companion(), storage = MemoryCheckpoint(), sink = FakeNotifications(), id = UUID().uuidString
        let before = model.notificationsEnabled
        defer { model.notificationsEnabled = before }
        model.notifications = sink; model.notificationEngine = NotificationEngine(storage: storage); model.notificationsEnabled = true
        try model.notificationEngine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        let inbox = #"{"items":[{"sequence":1,"id":"\#(id)","message":"waiting notice","created":"x","kind":"brief"}],"head":{"sequence":1,"id":"\#(id)"},"next":{"sequence":1,"id":"\#(id)"},"reset":false}"#
        await model.read(runtime: runtime) { path in
            Data((path.hasPrefix("/api/reminders") ? reminders : path.hasPrefix("/api/approvals") ? approvals : inbox).utf8)
        }
        return (model, sink)
    }
    @MainActor func testEverythingReadable() async throws {
        let (model, sink) = try await refreshed(approvals: "[]")
        XCTAssertEqual(sink.bodies, ["waiting notice"])
        XCTAssertTrue(model.approvalsLoaded)
        XCTAssertEqual(model.reminders.map(\.id), ["r1"])
        XCTAssertEqual(model.status, "NERV connesso")
    }
    @MainActor func testRejectedApprovalCardKeepsTheBannersAndSaysSo() async throws {
        let (model, sink) = try await refreshed(approvals: #"[{"id":"not a card"}]"#)
        XCTAssertEqual(sink.bodies, ["waiting notice"])
        XCTAssertFalse(model.approvalsLoaded, "the panel says the cards are unavailable, not that there are none")
        XCTAssertNotEqual(model.status, "NERV connesso")
        XCTAssertEqual(model.reminders.map(\.id), ["r1"])
    }
    @MainActor func testRejectedReminderListKeepsTheBannersAndSaysSo() async throws {
        let (model, sink) = try await refreshed(reminders: #"{"not":"a list"}"#, approvals: "[]")
        XCTAssertEqual(sink.bodies, ["waiting notice"])
        XCTAssertTrue(model.reminders.isEmpty)
        XCTAssertTrue(model.approvalsLoaded)
        XCTAssertNotEqual(model.status, "NERV connesso")
    }
}

/// B-543-T04 review: what the panel says after a failed, a cancelled and a later good read.
extension NotificationTests {
    private static let on = "Notifiche attive: nuovi messaggi e richieste di revisione"
    @MainActor private func companion() throws -> Companion {
        let model = Companion(), before = model.notificationsEnabled
        addTeardownBlock { @MainActor in model.notificationsEnabled = before }
        model.notifications = FakeNotifications(); model.notificationEngine = NotificationEngine(storage: MemoryCheckpoint()); model.notificationsEnabled = true
        try model.notificationEngine.baseline(runtime, head: InboxCheckpoint(sequence: 0, id: nil))
        return model
    }
    @MainActor private func read(_ model: Companion, approvals: String = "[]", reminders: String = "[]", inbox: String = #"{"items":[],"head":{"sequence":0},"next":{"sequence":0},"reset":false}"#) async {
        await model.read(runtime: runtime) { path in
            Data((path.hasPrefix("/api/reminders") ? reminders : path.hasPrefix("/api/approvals") ? approvals : inbox).utf8)
        }
    }
    @MainActor func testAGoodInboxReadClearsTheErrorOfAnEarlierOne() async throws {
        let model = try companion()
        await read(model, inbox: "not a page")
        XCTAssertNotEqual(model.notificationStatus, Self.on)
        await read(model)
        XCTAssertEqual(model.notificationStatus, Self.on)
    }
    @MainActor func testTheHistoryWarningStaysAfterGoodAndFailedReads() async throws {
        let model = try companion(), changed = "Cronologia cambiata: controlla la casella"
        await read(model, inbox: #"{"items":[],"head":{"sequence":0},"next":{"sequence":0},"reset":true}"#)
        XCTAssertEqual(model.notificationStatus, changed)
        await read(model)
        XCTAssertEqual(model.notificationStatus, changed)
        await read(model, inbox: "not a page")
        XCTAssertNotEqual(model.notificationStatus, changed)
        await read(model)
        XCTAssertEqual(model.notificationStatus, changed)
    }
    @MainActor func testACancelledReadChangesNothing() async throws {
        let model = try companion()
        await read(model, reminders: Self.reminders)
        for part in ["/api/approvals", "/api/reminders", "/api/inbox"] {
            await model.read(runtime: runtime) { path in
                if path.hasPrefix(part) { throw CancellationError() }
                return Data((path.hasPrefix("/api/reminders") ? Self.reminders : "[]").utf8)
            }
            XCTAssertEqual(model.status, "NERV connesso", part)
            XCTAssertEqual(model.notificationStatus, Self.on, part)
            XCTAssertTrue(model.approvalsLoaded, part)
            XCTAssertEqual(model.reminders.count, 1, part)
        }
    }
    @MainActor func testACancelledRefreshIsNotACertificateChange() async throws {
        let model = try companion()
        await read(model)
        // Port 9: nothing of NERV answers there; the request is cancelled before it is sent.
        model.credential = Credential(clientId: UUID().uuidString, token: String(repeating: "a", count: 64), expiresAt: Int64(Date().timeIntervalSince1970 * 1000) + 120_000, runtimeId: runtime, port: 9, webPort: 4317, fingerprint: String(repeating: "b", count: 64))
        let refresh = Task { await model.refresh() }
        refresh.cancel()
        await refresh.value
        XCTAssertEqual(model.status, "NERV connesso")
        XCTAssertTrue(model.approvalsLoaded)
    }
    @MainActor func testRejectedPartsAreNamedInOneTranslatedSentence() async throws {
        let model = try companion(), bad = #"{"not":"a list"}"#
        for (approvals, reminders, en, it) in [
            (bad, "[]", "Approval cards unavailable. Refresh to retry.", "Schede di approvazione non disponibili. Aggiorna per riprovare."),
            (#"[{"id":"x"}]"#, "[]", "Approval cards unavailable. Refresh to retry.", "Schede di approvazione non disponibili. Aggiorna per riprovare."),
            (String(repeating: " ", count: 1_048_577), "[]", "Approval cards unavailable. Refresh to retry.", "Schede di approvazione non disponibili. Aggiorna per riprovare."),
            ("[]", bad, "Reminders unavailable. Refresh to retry.", "Promemoria non disponibili. Aggiorna per riprovare."),
            (bad, bad, "Approval cards and reminders unavailable. Refresh to retry.", "Schede di approvazione e promemoria non disponibili. Aggiorna per riprovare."),
        ] {
            await read(model, approvals: approvals, reminders: reminders)
            let language = model.language
            model.language = "en"; XCTAssertEqual(model.tr(model.status), en)
            model.language = "it"; XCTAssertEqual(model.tr(model.status), it)
            model.language = language
        }
    }
}
