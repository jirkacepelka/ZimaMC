use regex::Regex;
use serde::Serialize;
use serde_json::{Map, Value};

#[derive(Debug, Clone, Serialize)]
pub struct CrashProblem {
    pub code: String,
    pub params: Map<String, Value>,
}

impl CrashProblem {
    fn simple(code: &str) -> Self {
        Self {
            code: code.into(),
            params: Map::new(),
        }
    }

    fn with_param(code: &str, k: &str, v: impl Into<Value>) -> Self {
        let mut params = Map::new();
        params.insert(k.into(), v.into());
        Self {
            code: code.into(),
            params,
        }
    }
}

/// Inspect recent server logs (and optional container exit code) to diagnose why a server crashed.
pub fn analyze_crash(logs: &str, exit_code: Option<i64>, port: u16) -> Option<CrashProblem> {
    if exit_code == Some(137) || logs.contains("OutOfMemoryError") || logs.contains("Java heap space") || logs.contains("Killed") {
        return Some(CrashProblem::simple("crash_oom"));
    }
    if logs.contains("FAILED TO BIND TO PORT") || logs.contains("Address already in use") || logs.contains("BindException") {
        return Some(CrashProblem::with_param("port_in_use", "port", port));
    }
    if logs.contains("UnsupportedClassVersionError") || logs.contains("has been compiled by a more recent version of the Java Runtime") {
        return Some(CrashProblem::simple("crash_java_version"));
    }
    if logs.contains("Permission denied (os error 13)") || logs.contains("AccessDeniedException") {
        return Some(CrashProblem::simple("crash_permission"));
    }
    if logs.contains("You need to agree to the EULA") {
        return Some(CrashProblem::simple("crash_eula"));
    }
    if let Ok(re) = Regex::new(r"(?i)(?:Mod '([^']+)' .*? requires ([^\r\n]+)|Missing or unsupported mandatory dependencies:\s*([^\r\n]+))") {
        if let Some(cap) = re.captures(logs) {
            let detail = cap
                .get(1)
                .and_then(|a| cap.get(2).map(|b| format!("{} → {}", a.as_str(), b.as_str())))
                .or_else(|| cap.get(3).map(|m| m.as_str().to_string()))
                .unwrap_or_default();
            if !detail.is_empty() {
                return Some(CrashProblem::with_param(
                    "crash_missing_mod",
                    "detail",
                    detail.chars().take(120).collect::<String>(),
                ));
            }
        }
    }
    if logs.contains("Incompatible mod set") || logs.contains("ModResolutionException") {
        return Some(CrashProblem::simple("crash_mod_conflict"));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_oom_and_port_and_java() {
        assert_eq!(analyze_crash("java.lang.OutOfMemoryError: Java heap space", None, 25565).unwrap().code, "crash_oom");
        assert_eq!(analyze_crash("", Some(137), 25565).unwrap().code, "crash_oom");
        assert_eq!(analyze_crash("**** FAILED TO BIND TO PORT!", None, 25565).unwrap().code, "port_in_use");
        assert_eq!(analyze_crash("java.lang.UnsupportedClassVersionError", None, 25565).unwrap().code, "crash_java_version");
    }
}
