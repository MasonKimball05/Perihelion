//! Folders on another machine, through its Homebase (internal/projects/remote.go
//! there). Perihelion names them homebase://<project>/<path>; src/remote.ts turns
//! file calls on those paths into calls to this one command, which is only
//! the HTTP: the base address, the token, and Homebase's answer or error.

use std::time::Duration;

/// http(s)://host[:port] only (no path, no user:password@).
pub fn check_base(base: &str) -> Result<String, String> {
    let b = base.trim().trim_end_matches('/');
    let rest = b
        .strip_prefix("http://")
        .or_else(|| b.strip_prefix("https://"))
        .ok_or_else(|| format!("the Homebase address must start with http:// or https://, not `{b}`"))?;
    let ok = !rest.is_empty() && !rest.starts_with(':') && rest.chars().all(|c| c.is_ascii_alphanumeric() || "-.:[]_".contains(c));
    if ok {
        Ok(b.to_string())
    } else {
        Err(format!("not a Homebase address: `{b}` (expected something like http://my-pc:8090)"))
    }
}

const OPS: &[&str] = &["list", "files", "read", "write", "create", "rename", "delete", "search"];

/// /api/remote/projects, or /api/remote/<project>/<op> with the project percent-encoded.
pub fn route(project: Option<&str>, op: &str) -> Result<String, String> {
    match project {
        None if op == "projects" => Ok("/api/remote/projects".into()),
        Some(p) if OPS.contains(&op) && !p.is_empty() && p != "." && p != ".." => {
            let enc: String = p
                .bytes()
                .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
                .collect();
            Ok(format!("/api/remote/{enc}/{op}"))
        }
        _ => Err(format!("not a remote call: {op}")),
    }
}

fn call(base: &str, token: &str, project: Option<&str>, op: &str, query: &[(String, String)], body: Option<String>) -> Result<String, String> {
    let base = check_base(base)?;
    let url = format!("{base}{}", route(project, op)?);
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(5)))
        .timeout_global(Some(Duration::from_secs(60)))
        // Your own network (Tailscale): never via an HTTP proxy.
        .proxy(None)
        .http_status_as_error(false)
        .build()
        .into();
    let auth = format!("Bearer {}", token.trim());
    let unreachable = |e: ureq::Error| format!("couldn't reach Homebase at {base}: {e}");
    let mut resp = match op {
        "write" => {
            let mut req = agent.put(&url).header("Authorization", &auth).header("X-Homebase", "1");
            for (k, v) in query {
                req = req.query(k, v);
            }
            req.send(body.unwrap_or_default()).map_err(unreachable)?
        }
        "create" | "rename" | "delete" => {
            let mut req = agent.post(&url).header("Authorization", &auth).header("X-Homebase", "1");
            for (k, v) in query {
                req = req.query(k, v);
            }
            req.send_empty().map_err(unreachable)?
        }
        _ => {
            let mut req = agent.get(&url).header("Authorization", &auth).header("X-Homebase", "1");
            for (k, v) in query {
                req = req.query(k, v);
            }
            req.call().map_err(unreachable)?
        }
    };
    let status = resp.status().as_u16();
    let text = resp.body_mut().with_config().limit(64 << 20).read_to_string().map_err(|e| e.to_string())?;
    match status {
        200 => Ok(text),
        404 if project.is_none() || text.trim_start().starts_with("404") => {
            Err(format!("Homebase at {base} doesn't do remote editing yet: update it, and set \"projects\": {{\"remote_edit\": true}} in its homebase.json"))
        }
        401 => Err("Homebase refused the remote token: copy remote-token.txt (next to homebase.json on that machine) into Settings → remote.token".into()),
        _ => Err(crate::ollama::error_text(status, &text)),
    }
}

/// /api/away, /api/away/mode, /api/away/tasks, /api/away/tasks/<id>/<action>: nothing else.
pub fn away_route(path: &str) -> bool {
    const ACTIONS: &[&str] = &["cancel", "retry", "accept", "discard", "delete", "diff", "log"];
    match path {
        "/api/away" | "/api/away/mode" | "/api/away/tasks" => true,
        _ => {
            let Some(rest) = path.strip_prefix("/api/away/tasks/") else { return false };
            let Some((id, action)) = rest.split_once('/') else { return false };
            let id_ok = !id.is_empty() && id.len() <= 24 && id.chars().all(|c| c.is_ascii_digit() || c == '-');
            id_ok && ACTIONS.contains(&action)
        }
    }
}

/// The Away queue on a Homebase (internal/away there): GET reads, POST changes (with its CSRF header).
#[tauri::command]
pub async fn away_call(base: String, token: String, path: String, body: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base = check_base(&base)?;
        if !away_route(&path) {
            return Err(format!("not an Away call: {path}"));
        }
        let url = format!("{base}{path}");
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_secs(5)))
            .timeout_global(Some(Duration::from_secs(60)))
            .proxy(None)
            .http_status_as_error(false)
            .build()
            .into();
        let auth = format!("Bearer {}", token.trim());
        let unreachable = |e: ureq::Error| format!("couldn't reach Homebase at {base}: {e}");
        let mut resp = match body {
            Some(b) => agent
                .post(&url)
                .header("Authorization", &auth)
                .header("X-Homebase", "1")
                .header("Content-Type", "application/json")
                .send(b)
                .map_err(unreachable)?,
            None => agent.get(&url).header("Authorization", &auth).header("X-Homebase", "1").call().map_err(unreachable)?,
        };
        let status = resp.status().as_u16();
        let text = resp.body_mut().with_config().limit(8 << 20).read_to_string().map_err(|e| e.to_string())?;
        match status {
            200 => Ok(text),
            404 if path == "/api/away" => Err(format!("Homebase at {base} doesn't have Away yet: update it")),
            _ => Err(crate::ollama::error_text(status, &text)),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// One file call to a Homebase; its JSON answer as text.
#[tauri::command]
pub async fn remote_call(
    base: String,
    token: String,
    project: Option<String>,
    op: String,
    query: Vec<(String, String)>,
    body: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || call(&base, &token, project.as_deref(), &op, &query, body))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_addresses() {
        assert_eq!(check_base("http://my-pc:8090/").unwrap(), "http://my-pc:8090");
        assert!(check_base("https://pc.tail1234.ts.net").is_ok());
        assert!(check_base("my-pc:8090").is_err());
        assert!(check_base("http://user:pw@host").is_err());
        assert!(check_base("http://host/ollama").is_err());
        assert!(check_base("file:///etc").is_err());
    }

    #[test]
    fn routes_are_fixed() {
        assert_eq!(route(None, "projects").unwrap(), "/api/remote/projects");
        assert_eq!(route(Some("perihelion"), "read").unwrap(), "/api/remote/perihelion/read");
        assert_eq!(route(Some("my app~2"), "list").unwrap(), "/api/remote/my%20app~2/list");
        assert_eq!(route(Some("../x"), "list").unwrap(), "/api/remote/..%2Fx/list");
        assert!(route(Some(".."), "list").is_err());
        assert!(route(Some("perihelion"), "projects").is_err());
        assert!(route(Some("perihelion"), "../../ollama/api/chat").is_err());
        assert!(route(None, "read").is_err());
    }

    #[test]
    fn only_away_routes() {
        assert!(away_route("/api/away"));
        assert!(away_route("/api/away/mode"));
        assert!(away_route("/api/away/tasks"));
        assert!(away_route("/api/away/tasks/1015-221650/accept"));
        assert!(away_route("/api/away/tasks/1015-221650-2/diff"));
        assert!(!away_route("/api/away/tasks/1015-221650/merge"));
        assert!(!away_route("/api/away/tasks/../../projects/x/git/push"));
        assert!(!away_route("/api/away/tasks/1015/accept/x"));
        assert!(!away_route("/api/apps/homebase/stop"));
        assert!(!away_route("/api/away/../apps/x/stop"));
    }

    /// Against a real Homebase with remote_edit on and a git repo "demo" in its
    /// roots: PERIHELION_TEST_HOMEBASE=http://127.0.0.1:18090 PERIHELION_TEST_TOKEN=… cargo test -- --ignored remote
    #[test]
    #[ignore]
    fn against_a_real_homebase() {
        let (Ok(base), Ok(token)) = (std::env::var("PERIHELION_TEST_HOMEBASE"), std::env::var("PERIHELION_TEST_TOKEN")) else { return };
        let q = |k: &str, v: &str| vec![(k.to_string(), v.to_string())];
        assert!(call(&base, &token, None, "projects", &[], None).unwrap().contains("\"id\":\"demo\""));
        call(&base, &token, Some("demo"), "write", &q("path", "notes/new.md"), Some("# héllo\n".into())).unwrap();
        let read = call(&base, &token, Some("demo"), "read", &q("path", "notes/new.md"), None).unwrap();
        assert!(read.contains("# héllo"), "{read}");
        call(&base, &token, Some("demo"), "rename", &[("from".into(), "notes/new.md".into()), ("to".into(), "notes/moved.md".into())], None).unwrap();
        let hits = call(&base, &token, Some("demo"), "search", &q("q", "HÉLLO"), None).unwrap();
        assert!(hits.contains("notes/moved.md"), "{hits}");
        call(&base, &token, Some("demo"), "delete", &q("path", "notes/moved.md"), None).unwrap();
        assert!(call(&base, &token, Some("demo"), "read", &q("path", "notes/moved.md"), None).is_err());
        let bad = call(&base, "wrong", Some("demo"), "read", &q("path", "a.txt"), None).unwrap_err();
        assert!(bad.contains("remote token"), "{bad}");
        let outside = call(&base, &token, Some("demo"), "write", &q("path", "../escape.txt"), Some("x".into())).unwrap_err();
        assert!(outside.contains("outside"), "{outside}");
    }
}
