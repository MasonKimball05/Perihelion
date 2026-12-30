//! The Preview: a browser for your local dev server, docked next to the editor.
//!
//! The previewed page is *not* loaded into Perihelion's own webview (an iframe of a
//! cross-origin page can't be inspected) and not given Perihelion's commands. It
//! gets its own child webview inside the window, and:
//!
//! - it only ever loads local URLs (`allowed_url`): localhost, 127.0.0.1,
//!   [::1], *.localhost, *.test. Anything else is cancelled, and a link to it
//!   opens in your browser instead. Perihelion's own UI origin is refused too.
//! - Tauri treats it as a *remote* origin, so no app command and no plugin
//!   command reaches Rust unless a capability lists it for that origin.
//!   `capabilities/preview.json` lists exactly one: `preview|event`, below,
//!   which just forwards a small JSON message to the window that owns the
//!   preview. The page can't read files, run git or open terminals.
//! - Perihelion talks to the page with `eval` of fixed functions from
//!   `preview_inspector.js` (picker on/off, swap a stylesheet). Arguments are
//!   JSON-encoded, never spliced in as code.
//!
//! One preview per window, labelled `preview-<window label>`.

use serde_json::Value;
use std::path::Path;
use std::time::Duration;
use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, Runtime, Url, Webview, WebviewBuilder, WebviewUrl};

const INSPECTOR: &str = include_str!("preview_inspector.js");
/// Messages bigger than this from the page are dropped (a console.log of a huge object).
const MAX_MESSAGE: usize = 64 * 1024;
pub const EVENT: &str = "preview-message";

/// True for the URLs the preview may load: http(s) on a local host name.
/// Everything else (other sites, file:, tauri:, javascript:, data:) is refused.
pub fn allowed_url(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else { return false };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip == std::net::Ipv4Addr::LOCALHOST || ip.is_unspecified(),
        Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback(),
        Err(_) => {
            let d = host.trim_end_matches('.').to_ascii_lowercase();
            d == "localhost" || d.ends_with(".localhost") || d.ends_with(".test")
        }
    }
}

/// `allowed_url`, minus Perihelion's own UI. In `tauri dev` the UI is served from
/// http://localhost:1430, and Tauri trusts every page on that origin as
/// Perihelion itself: previewing it would hand the page all of Perihelion's commands.
fn allowed_for<R: Runtime>(app: &tauri::AppHandle<R>, url: &Url) -> bool {
    let own = app.config().build.dev_url.as_ref().is_some_and(|d| d.origin() == url.origin());
    allowed_url(url) && !own
}

fn parse_allowed<R: Runtime>(app: &tauri::AppHandle<R>, url: &str) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|e| format!("{url}: {e}"))?;
    if allowed_for(app, &u) {
        Ok(u)
    } else {
        Err(format!("The preview only opens local URLs (localhost, 127.0.0.1, *.test): {url}"))
    }
}

fn label_for(window: &str) -> String {
    format!("preview-{window}")
}

/// Pushes a message to the Perihelion page in `window`. The payload's `kind` says
/// what it is; `trusted` is true only for messages Rust itself generated.
fn emit<R: Runtime>(app: &tauri::AppHandle<R>, window: &str, kind: &str, data: Value, trusted: bool) {
    let _ = app.emit_to(window, EVENT, serde_json::json!({ "kind": kind, "data": data, "trusted": trusted }));
}

/// The one command the previewed page may call (see capabilities/preview.json).
/// It forwards the inspector's message (a picked element, a console line…)
/// to the Perihelion page that owns this preview; Perihelion treats it as untrusted data.
#[tauri::command]
fn event<R: Runtime>(webview: Webview<R>, kind: String, data: Value) -> Result<(), String> {
    // Only preview webviews have this capability, but check anyway.
    if !webview.label().starts_with("preview-") {
        return Err("not a preview".into());
    }
    if kind.len() > 32 || data.to_string().len() > MAX_MESSAGE {
        return Err("message too large".into());
    }
    let window = webview.window().label().to_string();
    emit(webview.app_handle(), &window, &kind, data, false);
    Ok(())
}

/// Registers the `preview` plugin; its only command is `event`.
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new("preview").invoke_handler(tauri::generate_handler![event]).build()
}

fn find<R: Runtime>(caller: &Webview<R>) -> Option<Webview<R>> {
    caller.app_handle().get_webview(&label_for(caller.window().label()))
}

/// Opens the preview at `url` (or navigates the existing one there).
/// Position and size are in CSS pixels relative to the window, as
/// getBoundingClientRect() reports them.
#[tauri::command]
pub async fn preview_open<R: Runtime>(caller: Webview<R>, url: String, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    let app = caller.app_handle().clone();
    let target = parse_allowed(&app, &url)?;
    if let Some(existing) = find(&caller) {
        return existing.navigate(target).map_err(|e| e.to_string());
    }
    let window = caller.window();
    let owner = window.label().to_string();
    let (nav_app, nav_owner) = (app.clone(), owner.clone());
    let (load_app, load_owner) = (app.clone(), owner.clone());
    let (popup_app, popup_owner) = (app.clone(), owner.clone());
    let builder = WebviewBuilder::new(label_for(&owner), WebviewUrl::External(target))
        .initialization_script(INSPECTOR)
        // Every navigation (links, redirects, form posts, iframes) is checked.
        .on_navigation(move |u| {
            let ok = allowed_for(&nav_app, u) || matches!(u.scheme(), "about" | "blob" | "data");
            if !ok {
                emit(&nav_app, &nav_owner, "blocked", Value::String(u.to_string()), true);
            }
            ok
        })
        // target=_blank and window.open(): never a new Perihelion window. Local
        // ones open in the preview; anything else is offered to your browser.
        .on_new_window(move |u, _| {
            emit(&popup_app, &popup_owner, "popup", Value::String(u.to_string()), true);
            tauri::webview::NewWindowResponse::Deny
        })
        .on_page_load(move |_, payload| {
            let phase = match payload.event() {
                tauri::webview::PageLoadEvent::Started => "started",
                tauri::webview::PageLoadEvent::Finished => "finished",
            };
            emit(&load_app, &load_owner, "load", serde_json::json!({ "url": payload.url().as_str(), "phase": phase }), true);
        });
    window
        .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(width.max(1.0), height.max(1.0)))
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Moves / resizes the preview, or hides it (an overlay like the palette is
/// open, or the pane is closed). Hiding hands keyboard focus back to Perihelion.
#[tauri::command]
pub fn preview_bounds<R: Runtime>(caller: Webview<R>, x: f64, y: f64, width: f64, height: f64, visible: bool) -> Result<(), String> {
    let Some(wv) = find(&caller) else { return Ok(()) };
    if visible {
        wv.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
        wv.set_size(LogicalSize::new(width.max(1.0), height.max(1.0))).map_err(|e| e.to_string())?;
        wv.show().map_err(|e| e.to_string())
    } else {
        wv.hide().map_err(|e| e.to_string())?;
        let _ = caller.set_focus();
        Ok(())
    }
}

/// Toolbar actions. `devtools` opens the real WebKit Web Inspector (release
/// builds need tauri's `devtools` feature; see Cargo.toml).
#[tauri::command]
pub fn preview_control<R: Runtime>(caller: Webview<R>, action: String) -> Result<(), String> {
    let Some(wv) = find(&caller) else { return Ok(()) };
    match action.as_str() {
        "reload" => wv.reload().map_err(|e| e.to_string()),
        "back" => wv.eval("history.back()").map_err(|e| e.to_string()),
        "forward" => wv.eval("history.forward()").map_err(|e| e.to_string()),
        "picker-on" => wv.eval("window.__perihelionPreview && window.__perihelionPreview.picker(true)").map_err(|e| e.to_string()),
        "picker-off" => wv.eval("window.__perihelionPreview && window.__perihelionPreview.picker(false)").map_err(|e| e.to_string()),
        "devtools" => {
            wv.open_devtools();
            Ok(())
        }
        "focus" => wv.set_focus().map_err(|e| e.to_string()),
        "close" => {
            let _ = caller.set_focus();
            wv.close().map_err(|e| e.to_string())
        }
        other => Err(format!("unknown preview action {other}")),
    }
}

/// Swaps the page's stylesheets whose path ends in `file` (a saved .css
/// file's name) for a fresh copy, without reloading. Returns nothing; the
/// page reports back with a "css" message saying how many it swapped.
#[tauri::command]
pub fn preview_css<R: Runtime>(caller: Webview<R>, file: String) -> Result<(), String> {
    let Some(wv) = find(&caller) else { return Ok(()) };
    let arg = serde_json::to_string(&file).map_err(|e| e.to_string())?;
    wv.eval(format!("window.__perihelionPreview && window.__perihelionPreview.swapCss({arg})")).map_err(|e| e.to_string())
}

/// Is the server answering? Returns the HTTP status (any status counts as
/// "up", a 500 included) or None when nothing is listening yet. Used to wait
/// for Django's runserver to come back after it restarts on a .py save.
#[tauri::command]
pub async fn preview_ping<R: Runtime>(app: tauri::AppHandle<R>, url: String) -> Result<Option<u16>, String> {
    let u = parse_allowed(&app, &url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_millis(1500)))
            .http_status_as_error(false)
            .max_redirects(0)
            .build()
            .into();
        agent.head(u.as_str()).call().ok().map(|r| r.status().as_u16())
    })
    .await
    .map_err(|e| e.to_string())
}

/// Files the element locator searches: templates and components, not
/// compiled or vendored output (bootstrap.min.js also says "btn btn-primary").
pub fn is_template_file(rel: &Path) -> bool {
    let name = rel.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    if name.contains(".min.") || name.ends_with(".map") {
        return false;
    }
    let skip_dirs = ["static", "staticfiles", "vendor", "dist", "build", "coverage", "htmlcov", "public", "out"];
    let in_skipped = rel.parent().is_some_and(|p| p.components().any(|c| skip_dirs.contains(&c.as_os_str().to_string_lossy().to_ascii_lowercase().as_str())));
    let ext = rel.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        // Markup: always, even under static/ (some projects keep templates there).
        "html" | "htm" | "djhtml" | "jinja" | "jinja2" | "j2" | "svelte" | "vue" | "astro" | "hbs" | "handlebars" | "ejs" | "erb" | "mdx" => true,
        // Components: JSX/TSX anywhere outside build output.
        "jsx" | "tsx" | "js" | "mjs" | "ts" => !in_skipped,
        _ => false,
    }
}

/// The locator's search: a project search restricted to template files,
/// regex and case-sensitive (classes and ids are). See src/modules/preview/locate.ts.
#[tauri::command]
pub async fn preview_search(root: String, pattern: String) -> Result<crate::workspace::SearchResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = Path::new(&root);
        crate::workspace::search_filtered(
            root,
            &pattern,
            crate::workspace::SearchOpts { regex: true, case_sensitive: true },
            &|p: &Path| is_template_file(p.strip_prefix(root).unwrap_or(p)),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(s: &str) -> bool {
        allowed_url(&Url::parse(s).unwrap())
    }

    #[test]
    fn local_dev_servers_are_allowed() {
        for u in [
            "http://127.0.0.1:8000/",
            "http://localhost:5173/src/App.tsx",
            "https://localhost:3000",
            "http://[::1]:8000/admin/",
            "http://parliament.localhost:8000/",
            "http://myapp.test/",
            "http://LOCALHOST:8000/",
            "http://0.0.0.0:8000/",
        ] {
            assert!(ok(u), "{u}");
        }
    }

    #[test]
    fn everything_else_is_refused() {
        for u in [
            "https://example.com/",
            "http://localhost.example.com/",
            "http://evil.com/?localhost",
            "http://127.0.0.2:8000/",
            "http://10.0.0.5:8000/",
            "http://user:pw@localhost:8000/",
            "file:///etc/passwd",
            "tauri://localhost/index.html",
            "javascript:alert(1)",
            "data:text/html,hi",
            "http://test/",
            "ftp://localhost/",
        ] {
            assert!(!ok(u), "{u}");
        }
    }

    #[test]
    fn capability_patterns_match_the_allow_list() {
        // The capability file is what Tauri enforces; keep it in step with allowed_url.
        let cap: Value = serde_json::from_str(include_str!("../capabilities/preview.json")).unwrap();
        let patterns: Vec<tauri::utils::acl::RemoteUrlPattern> =
            cap["remote"]["urls"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().parse().unwrap()).collect();
        let matched = |s: &str| patterns.iter().any(|p| p.test(&Url::parse(s).unwrap()));
        for u in ["http://127.0.0.1:8000/x?y=1", "http://localhost:5173/", "https://localhost/", "http://[::1]:8000/", "http://a.localhost:8000/", "http://myapp.test/"] {
            assert!(matched(u), "{u}");
        }
        for u in ["https://example.com/", "http://localhost.example.com/", "tauri://localhost/"] {
            assert!(!matched(u), "{u}");
        }
        assert_eq!(cap["permissions"], serde_json::json!(["preview:allow-event"]));
    }

    #[test]
    fn template_filter_keeps_markup_and_components_only() {
        for f in ["blog/templates/blog/post_list.html", "templates/base.html", "src/App.tsx", "src/Card.jsx", "web/src/routes/+page.svelte", "static/partials/x.html"] {
            assert!(is_template_file(Path::new(f)), "{f}");
        }
        for f in ["blog/views.py", "static/js/app.js", "static/css/site.css", "assets/bootstrap.min.js", "dist/index.js", "node/x.map", "README.md"] {
            assert!(!is_template_file(Path::new(f)), "{f}");
        }
    }

    #[test]
    fn locator_search_only_reads_templates() {
        let t = tempfile::tempdir().unwrap();
        let p = t.path();
        std::fs::create_dir_all(p.join("blog/templates/blog")).unwrap();
        std::fs::create_dir_all(p.join("static/css")).unwrap();
        std::fs::write(p.join("blog/templates/blog/post_list.html"), "<div class=\"card\">\n  <a class=\"btn btn-primary\">Read more</a>\n</div>\n").unwrap();
        std::fs::write(p.join("static/css/site.css"), ".btn-primary { color: red }\n").unwrap();
        std::fs::write(p.join("blog/views.py"), "# btn-primary\n").unwrap();
        let r = crate::workspace::search_filtered(
            p,
            r"\bbtn-primary\b",
            crate::workspace::SearchOpts { regex: true, case_sensitive: true },
            &|f: &Path| is_template_file(f.strip_prefix(p).unwrap_or(f)),
        )
        .unwrap();
        let found: Vec<_> = r.hits.iter().map(|h| (h.path.as_str(), h.line)).collect();
        assert_eq!(found, vec![("blog/templates/blog/post_list.html", 2)]);
    }

    #[test]
    fn rust_regex_accepts_the_locators_patterns() {
        // Generated by buildTerms/searchPattern (src/modules/preview/locate.ts)
        // for <a class="btn btn-primary" href="/posts/2/">Read more</a>.
        let pattern = r#"(?:\bhref\s*=\s*\{?\s*["'`]/posts/2/["'`])|(?:(?:^|[\s"'`])btn(?:$|[\s"'`]))|(?:(?:^|[\s"'`])btn\-primary(?:$|[\s"'`]))|(?:btn btn\-primary)|(?:Read\s+more)|(?:Latest\s+posts)|(?:\bid\s*=\s*\{?\s*["'`]post\-2["'`])|(?:(?:^|[\s"'`])card(?:$|[\s"'`]))|(?:(?:^|[\s"'`])post(?:$|[\s"'`]))"#;
        let t = tempfile::tempdir().unwrap();
        let p = t.path();
        std::fs::create_dir_all(p.join("templates")).unwrap();
        std::fs::write(
            p.join("templates/post_list.html"),
            "<h1>Latest posts</h1>\n<article class=\"card post\">\n  <a class=\"btn btn-primary\" href=\"{% url 'x' %}\">Read more</a>\n</article>\n<p>nothing</p>\n",
        )
        .unwrap();
        let r = crate::workspace::search_filtered(p, pattern, crate::workspace::SearchOpts { regex: true, case_sensitive: true }, &|_| true).unwrap();
        let lines: Vec<_> = r.hits.iter().map(|h| h.line).collect();
        assert_eq!(lines, vec![1, 2, 3]);
    }
}

