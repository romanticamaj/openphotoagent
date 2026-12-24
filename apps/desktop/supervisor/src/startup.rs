//! How long the shell waits for the API to answer the first time (DESK-072). Sixty quiet seconds mean something is
//! wrong. A backup or an upgrade of the library's data is not quiet: the API says so in `run/starting.json`, and on a
//! large library it takes minutes. The shell used to give up in the middle of it, and the first start of a new version
//! looked like a failure.

use std::path::{Path, PathBuf};
use std::time::Duration;

/// without a word from the API
pub const QUIET: Duration = Duration::from_secs(60);
/// one backup or upgrade
pub const WORKING: Duration = Duration::from_secs(60 * 60);

pub fn phase_file(home: &Path) -> PathBuf {
    home.join("run").join("starting.json")
}

/// What the API says it is doing; only the names the start-up screen has words for.
pub fn phase(text: &str) -> Option<&'static str> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    match v["phase"].as_str()? {
        "upgrade" => Some("upgrade"),
        "backup" => Some("backup"),
        _ => None,
    }
}

/// `quiet`: since the API was started or last worked. `working`: how long it has been at what it says it is doing.
pub fn keep_waiting(alive: bool, quiet: Duration, working: Option<Duration>) -> bool {
    match working {
        Some(w) if alive => w < WORKING,
        _ => quiet < QUIET,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desk_072_an_upgrade_is_waited_for_and_silence_is_not() {
        let s = Duration::from_secs;
        assert!(keep_waiting(true, s(59), None));
        assert!(!keep_waiting(true, s(60), None));
        assert!(keep_waiting(true, s(60), Some(s(90)))); // the first start of a new version on a real library
        assert!(!keep_waiting(true, s(0), Some(s(3600))));
        assert!(!keep_waiting(false, s(61), Some(s(1)))); // it died in the middle: its note means nothing
        assert!(keep_waiting(false, s(5), None)); // how it ended is read from its exit code, as before
    }

    #[test]
    fn desk_072_only_known_phases_are_shown() {
        assert_eq!(phase(r#"{"phase":"upgrade"}"#), Some("upgrade"));
        assert_eq!(phase(r#"{"phase":"backup"}"#), Some("backup"));
        for bad in [r#"{"phase":"x"}"#, "{}", "", "{\"pha"] {
            assert_eq!(phase(bad), None);
        }
    }
}
