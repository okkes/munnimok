import Foundation
import Security
import Capacitor
import SQLCipher

// What the SQLite plugin cannot tell or do about munni's encrypted databases. It answers "no key" for a key the phone
// will not hand over yet, and "Cannot open the DB" whatever the engine said; and no web code may touch the files.
@objc(StoreGuardPlugin)
public class StoreGuardPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "StoreGuardPlugin"
    public let jsName = "StoreGuard"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "key", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dropKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "files", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "move", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "diagnose", returnType: CAPPluginReturnPromise)
    ]

    // where the SQLite plugin keeps its key: the name with the configured prefix, and the one it used before that
    private static let service = "unlockSecret"
    private static let accounts = ["munni_CapacitorSQLitePlugin", "CapacitorSQLitePlugin"]
    private static let prefix = "munni_"
    private static let suffix = "SQLite.db"
    private static let sidecars = ["-journal", "-wal", "-shm"]

    private struct Refused: LocalizedError {
        let text: String
        var errorDescription: String? { text }
    }

    // MARK: - the key

    private static func item(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: account, kSecAttrService as String: service]
    }

    private static func read(_ account: String) -> (status: OSStatus, secret: String?, access: String?) {
        var query = item(account)
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecReturnAttributes as String] = true
        query[kSecReturnData as String] = true
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        guard status == errSecSuccess, let held = found as? [String: Any], let data = held[kSecValueData as String] as? Data else {
            return (status, nil, nil)
        }
        return (status, String(data: data, encoding: .utf8), held[kSecAttrAccessible as String] as? String)
    }

    /// present, absent, locked (the phone has not been unlocked yet) or unreadable, with the keychain's own code
    @objc func key(_ call: CAPPluginCall) {
        var refused: OSStatus?
        for account in Self.accounts {
            let held = Self.read(account)
            if held.status == errSecSuccess {
                Self.keepOnThisPhone(account, held.access)
                call.resolve(["state": "present"])
                return
            }
            if held.status != errSecItemNotFound && refused == nil { refused = held.status }
        }
        guard let status = refused else {
            call.resolve(["state": "absent"])
            return
        }
        call.resolve(["state": status == errSecInteractionNotAllowed ? "locked" : "unreadable", "detail": "keychain \(status)"])
    }

    // the plugin stores its key readable only while the phone is unlocked, so a start in the background met no key; and
    // as one a backup may carry to another phone, where the databases it opens never arrive
    private static func keepOnThisPhone(_ account: String, _ access: String?) {
        let wanted = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        if access == wanted as String { return }
        SecItemUpdate(item(account) as CFDictionary, [kSecAttrAccessible as String: wanted] as CFDictionary)
    }

    /// only on the person's own "rebuild": whatever the key opened is lost with it
    @objc func dropKey(_ call: CAPPluginCall) {
        for account in Self.accounts {
            let status = SecItemDelete(Self.item(account) as CFDictionary)
            if status != errSecSuccess && status != errSecItemNotFound {
                call.reject("keychain \(status)")
                return
            }
        }
        call.resolve(["restarts": false])
    }

    // MARK: - the files

    private static func folder() throws -> URL {
        try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    }

    private static func file(_ call: CAPPluginCall, _ option: String) throws -> URL {
        guard let name = call.getString(option), name.hasPrefix(prefix), !name.contains("/") else {
            throw Refused(text: "\(option) is not a database of munni")
        }
        return try folder().appendingPathComponent(name + suffix)
    }

    private static func beside(_ url: URL, _ sidecar: String) -> URL {
        URL(fileURLWithPath: url.path + sidecar)
    }

    private static func clear(_ url: URL) throws {
        for path in [url] + sidecars.map({ beside(url, $0) }) where FileManager.default.fileExists(atPath: path.path) {
            try FileManager.default.removeItem(at: path)
        }
    }

    // a backup would carry a database without the key that opens it
    private static func keepOutOfBackups(_ url: URL) {
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? target.setResourceValues(values)
    }

    /// munni's databases here and the room left. A folder that cannot be read rejects: it must never look like "none"
    @objc func files(_ call: CAPPluginCall) {
        do {
            let folder = try Self.folder()
            var found: [[String: Any]] = []
            for name in try FileManager.default.contentsOfDirectory(atPath: folder.path) where name.hasPrefix(Self.prefix) && name.hasSuffix(Self.suffix) {
                let url = folder.appendingPathComponent(name)
                let about = try FileManager.default.attributesOfItem(atPath: url.path)
                Self.keepOutOfBackups(url)
                found.append([
                    "name": String(name.dropLast(Self.suffix.count)),
                    "bytes": (about[.size] as? NSNumber)?.doubleValue ?? 0,
                    "at": ((about[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0) * 1000
                ])
            }
            let room = try folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage
            call.resolve(["files": found, "free": Double(room ?? 0)])
        } catch {
            call.reject("files: \(error.localizedDescription)")
        }
    }

    /// of a closed database, its sidecars with it: after a crash the last word is in there
    @objc func copy(_ call: CAPPluginCall) {
        do {
            let from = try Self.file(call, "from")
            let to = try Self.file(call, "to")
            try Self.clear(to)
            for sidecar in Self.sidecars where FileManager.default.fileExists(atPath: Self.beside(from, sidecar).path) {
                try FileManager.default.copyItem(at: Self.beside(from, sidecar), to: Self.beside(to, sidecar))
            }
            try FileManager.default.copyItem(at: from, to: to)
            // a copy keeps the date of what it copies; here the date says when the copy was made
            try FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: to.path)
            Self.keepOutOfBackups(to)
            call.resolve()
        } catch {
            call.reject("copy: \(error.localizedDescription)")
        }
    }

    @objc func move(_ call: CAPPluginCall) {
        do {
            let from = try Self.file(call, "from")
            let to = try Self.file(call, "to")
            try Self.clear(to)
            for sidecar in Self.sidecars where FileManager.default.fileExists(atPath: Self.beside(from, sidecar).path) {
                try FileManager.default.moveItem(at: Self.beside(from, sidecar), to: Self.beside(to, sidecar))
            }
            try FileManager.default.moveItem(at: from, to: to)
            Self.keepOutOfBackups(to)
            call.resolve()
        } catch {
            call.reject("move: \(error.localizedDescription)")
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        do {
            try Self.clear(try Self.file(call, "name"))
            call.resolve()
        } catch {
            call.reject("remove: \(error.localizedDescription)")
        }
    }

    /// the engine's own answer to opening a database, read only: its extended result code and its words
    @objc func diagnose(_ call: CAPPluginCall) {
        do {
            let url = try Self.file(call, "name")
            // without the key the engine calls every sealed file damaged
            guard let secret = Self.accounts.lazy.compactMap({ Self.read($0).secret }).first else {
                call.resolve(["code": -1, "message": "no key to open it with"])
                return
            }
            var db: OpaquePointer?
            defer { sqlite3_close_v2(db) }
            var code = sqlite3_open_v2(url.path, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_FULLMUTEX, nil)
            if code == SQLITE_OK {
                code = sqlite3_exec(db, "PRAGMA key = '\(secret.replacingOccurrences(of: "'", with: "''"))'", nil, nil, nil)
            }
            if code == SQLITE_OK { code = sqlite3_exec(db, "SELECT count(*) FROM sqlite_master", nil, nil, nil) }
            let words = db.flatMap { sqlite3_errmsg($0) }.map { String(cString: $0) } ?? ""
            call.resolve(["code": Int(db == nil || code == SQLITE_OK ? code : sqlite3_extended_errcode(db)), "message": words])
        } catch {
            call.reject("diagnose: \(error.localizedDescription)")
        }
    }
}
