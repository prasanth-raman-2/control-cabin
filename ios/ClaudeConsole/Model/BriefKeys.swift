import Foundation

/// The read/save keys the briefing, the news archive and the reading list all
/// share. Mirrors `slugOf()`/`itemKey()` in `server/src/briefprefs.ts` and
/// `itemSlug()`/`itemKey()` in `web/src/components/TodayView.tsx` exactly.
///
/// Exactness matters more than elegance here: an item marked read on iOS has to
/// compute the same key the web computed, or the read mark silently fails to
/// carry over. The server's slug is
///
///     title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60)
///
/// and that regex is ASCII-only — `é` is NOT `[a-z]`, so it becomes a dash —
/// and it never trims a leading or trailing dash. An earlier version of this
/// used `isAlphabetic` (which matches every Unicode letter) and trimmed the
/// ends; both diverged from the server.
func itemSlug(_ title: String) -> String {
    var collapsed = ""
    var lastWasDash = false
    for scalar in title.lowercased().unicodeScalars {
        if ("a"..."z").contains(scalar) || ("0"..."9").contains(scalar) {
            collapsed.unicodeScalars.append(scalar)
            lastWasDash = false
        } else if !lastWasDash {
            collapsed.append("-")
            lastWasDash = true
        }
    }
    return String(collapsed.prefix(60))
}

/// `tech:`, `world:`, `learn:` for the briefing; `news:` for the archive.
func itemKey(_ kind: String, _ title: String) -> String {
    "\(kind):\(itemSlug(title))"
}
