//! Updates from Perihelion's releases on GitHub, the way Eclipse does them.
//!
//! A release is tagged `release-<build>` (the minute it was built, which is
//! what copies compare) and named "Perihelion 26.1.0.0" (what people see). See
//! docs/RELEASES.md and tools/release/.
//!
//! Nothing downloaded replaces the app until macOS vouches for it: signed with
//! the maker's Developer ID, notarized by Apple, the same app, and newer. The
//! swap happens after Perihelion has quit (update_swap.sh) and undoes itself if the
//! new copy doesn't start.
//!
//! Perihelion is one process with many windows, so the state lives here once and is
//! sent to all of them as an `updates` event. The interface is
//! src/modules/updates/.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const LATEST: &str = "https://api.github.com/repos/MasonKimball05/Perihelion/releases/latest";
const DOWNLOADS: &str = "https://github.com/MasonKimball05/Perihelion/releases/download/";
const TAG_PREFIX: &str = "release-";
const ASSET: &str = "Perihelion.zip";
/// The maker's Apple Developer team, and a Developer ID Application certificate (the OID) issued to it.
const REQUIREMENT: &str = "anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"F4P3T9JYP2\"";
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const MAX_JSON: u64 = 2 * 1024 * 1024;
const MAX_ZIP: u64 = 500 * 1024 * 1024;
const SWAP: &str = include_str!("update_swap.sh");
/// macOS runs a downloaded app from here until it's moved out of Downloads.
const TRANSLOCATED: &str = "/AppTranslocation/";

/// Something a test build (`--features update-test`) may stand in for: the
/// feed, codesign, spctl, open. A release has none of this compiled in
/// (tools/release checks), so nothing outside the app can change its checks.
fn overridable(_name: &str, normal: &str) -> String {
    #[cfg(feature = "update-test")]
    if let Ok(v) = std::env::var(_name) {
        return v;
    }
    normal.to_string()
}

// ---------------- this copy ----------------

#[derive(Clone, Debug, PartialEq)]
pub struct Bundle {
    path: PathBuf,
    id: String,
    version: String,
    /// When it was built, like 202612281306; 0 for a copy built on this computer.
    build: u64,
    needs: String,
}

#[cfg(target_os = "macos")]
fn read_bundle(path: &Path) -> Option<Bundle> {
    let info = plist::Value::from_file(path.join("Contents/Info.plist")).ok()?;
    let info = info.as_dictionary()?;
    let text = |key: &str| info.get(key).and_then(|v| v.as_string()).unwrap_or_default().to_string();
    Some(Bundle {
        path: path.to_path_buf(),
        id: text("CFBundleIdentifier"),
        version: text("CFBundleShortVersionString"),
        build: build_number(&text("CFBundleVersion")),
        needs: text("LSMinimumSystemVersion"),
    })
}

#[cfg(not(target_os = "macos"))]
fn read_bundle(_path: &Path) -> Option<Bundle> {
    None
}

/// 0 unless it's a whole number: a local build's is Tauri's "0.1.0".
fn build_number(text: &str) -> u64 {
    if text.chars().all(|c| c.is_ascii_digit()) { text.parse().unwrap_or(0) } else { 0 }
}

/// The .app this runs from; None from a folder of source.
fn this_copy() -> Option<&'static Bundle> {
    static COPY: std::sync::OnceLock<Option<Bundle>> = std::sync::OnceLock::new();
    COPY.get_or_init(|| {
        let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
        read_bundle(exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app"))?)
    })
    .as_ref()
}

// ---------------- what a release says ----------------

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Found {
    version: String,
    build: u64,
    size: u64,
    notes: String,
    #[serde(skip)]
    url: String,
}

fn numbers(version: &str) -> Vec<u32> {
    version.split(|c: char| !c.is_ascii_digit()).filter_map(|n| n.parse().ok()).collect()
}

/// Whether macOS `have` is at least `needs` (yes, when either can't be told).
fn runs_on(needs: &str, have: &str) -> bool {
    let (needs, mut have) = (numbers(needs), numbers(have));
    if have.is_empty() {
        return true;
    }
    have.resize(have.len().max(needs.len()), 0);
    have >= needs
}

/// `<!-- needs macOS 11.0 -->` in the notes, unseen on GitHub: tools/release puts it there.
fn needs_macos(body: &str) -> (String, String) {
    const OPEN: &str = "<!-- needs macOS ";
    let Some(start) = body.find(OPEN) else { return (String::new(), body.trim().to_string()) };
    let Some(end) = body[start..].find("-->") else { return (String::new(), body.trim().to_string()) };
    let needs = body[start + OPEN.len()..start + end].trim().to_string();
    (needs, format!("{}{}", &body[..start], &body[start + end + 3..]).trim().to_string())
}

/// The newest release if it's newer than `have`.
fn newer(release: &Value, have: u64) -> Option<(Found, String)> {
    let tag = release["tag_name"].as_str().unwrap_or_default();
    let build = build_number(tag.strip_prefix(TAG_PREFIX)?);
    let asset = release["assets"].as_array()?.iter().find(|a| a["name"] == ASSET)?;
    let url = asset["browser_download_url"].as_str()?;
    if build == 0 || build <= have {
        return None;
    }
    let (needs, notes) = needs_macos(release["body"].as_str().unwrap_or_default());
    let name = release["name"].as_str().unwrap_or(tag);
    let version = name.strip_prefix("Perihelion").unwrap_or(name).trim().to_string();
    Some((Found { version, build, size: asset["size"].as_u64().unwrap_or(0), notes, url: url.to_string() }, needs))
}

/// Whether a file is one of Perihelion's releases (GitHub names compare without case).
fn ours(url: &str, downloads: &str) -> bool {
    url.get(..downloads.len()).is_some_and(|start| start.eq_ignore_ascii_case(downloads))
}

/// Why this copy can't be replaced where it is, or None.
fn stuck(bundle: &Path) -> Option<String> {
    let path = bundle.to_string_lossy();
    if path.contains(TRANSLOCATED) || (path.starts_with("/Volumes/") && !can_write(bundle)) {
        return Some("Move Perihelion to the Applications folder to get updates.".into());
    }
    let parent = bundle.parent()?;
    (!can_write(bundle) || !can_write(parent)).then(|| format!("This account can't change {path}."))
}

fn can_write(path: &Path) -> bool {
    run("/bin/test", &["-w", &path.to_string_lossy()]).0
}

fn macos_version() -> String {
    run("/usr/bin/sw_vers", &["-productVersion"]).1
}

fn run(program: &str, args: &[&str]) -> (bool, String) {
    match std::process::Command::new(program).args(args).output() {
        Ok(out) => {
            let said = if out.stderr.is_empty() { &out.stdout } else { &out.stderr };
            (out.status.success(), String::from_utf8_lossy(said).trim().to_string())
        }
        Err(e) => (false, e.to_string()),
    }
}

/// Why a downloaded app mustn't be installed, or None when macOS vouches for it.
fn problem(app: &Path, have: &Bundle, macos: &str, run: &dyn Fn(&str, &[&str]) -> (bool, String)) -> Option<String> {
    let Some(new) = read_bundle(app) else { return Some("It isn't an app.".into()) };
    if new.id != have.id {
        return Some("It isn't Perihelion.".into());
    }
    if new.build <= have.build {
        return Some("It isn't newer than this copy.".into());
    }
    if !runs_on(&new.needs, macos) {
        return Some(format!("It needs macOS {} or later.", new.needs));
    }
    let path = app.to_string_lossy();
    let (ok, said) = run(
        &overridable("PERIHELION_UPDATE_CODESIGN", "/usr/bin/codesign"),
        &["--verify", "--deep", "--strict", &format!("-R={REQUIREMENT}"), &path],
    );
    if !ok {
        return Some(format!("Its signature isn't Perihelion's maker's ({}).", said.lines().last().unwrap_or("no detail")));
    }
    let (ok, _) = run(&overridable("PERIHELION_UPDATE_SPCTL", "/usr/sbin/spctl"), &["--assess", "--type", "execute", &path]);
    (!ok).then(|| "Apple hasn't notarized it.".into())
}

// ---------------- the state ----------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    #[default]
    Idle,
    Checking,
    /// Nothing newer.
    Current,
    Available,
    /// There's one, but this copy can't take it (see `reason`).
    Blocked,
    /// Couldn't look.
    Unavailable,
    Downloading,
    /// Downloaded and checked: it goes in when Perihelion quits.
    Ready,
    Failed,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    phase: Phase,
    found: Option<Found>,
    reason: String,
    /// Downloading: how far, and what it's doing.
    percent: u8,
    step: String,
    /// It waits for you to quit, rather than restarting Perihelion once it's here.
    on_quit: bool,
}

#[derive(Default)]
struct Inner {
    status: Status,
    /// The checked app waiting to go in.
    staged: Option<(PathBuf, Found)>,
    looked: Option<Instant>,
    /// The download that counts: one that was cancelled has an older number.
    job: u64,
    /// Restarting for an update: the windows that haven't said they're ready.
    closing: Option<HashSet<String>>,
    /// Perihelion is opened again after the swap.
    reopen: bool,
}

#[derive(Default)]
pub struct Updates(Mutex<Inner>);

impl Updates {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn set(app: &AppHandle, change: impl FnOnce(&mut Inner)) {
    let state = app.state::<Updates>();
    let status = {
        let mut inner = state.lock();
        change(&mut inner);
        inner.status.clone()
    };
    let _ = app.emit("updates", status);
}

fn work_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_cache_dir().map_err(|e| e.to_string())?.join("update"))
}

// ---------------- remembered between launches ----------------

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    /// A build you chose to skip: not offered again by itself.
    skipped: u64,
    running: String,
    before: String,
    /// Release notes: which version's parts you've looked at.
    seen_version: String,
    seen: Vec<String>,
}

static KEPT: Mutex<()> = Mutex::new(());

fn kept_path() -> PathBuf {
    crate::old_name::data_dir().join("updates.json")
}

fn read_kept(path: &Path) -> Kept {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn change_kept(path: &Path, change: impl FnOnce(&mut Kept)) -> Kept {
    let _one_at_a_time = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    let before = read_kept(path);
    let mut kept = before.clone();
    change(&mut kept);
    if kept != before {
        let tmp = path.with_extension("json.new");
        let _ = path.parent().map(std::fs::create_dir_all);
        let text = serde_json::to_string_pretty(&kept).unwrap_or_default();
        if let Err(e) = std::fs::write(&tmp, text).and_then(|()| std::fs::rename(&tmp, path)) {
            eprintln!("Couldn't remember {}: {e}", path.display());
        }
    }
    kept
}

/// Which version is running, so the notes can say which one it was updated from. True when it's a new one.
fn note_version(path: &Path, version: &str) -> bool {
    let mut updated = false;
    change_kept(path, |k| {
        if k.running != version {
            updated = !k.running.is_empty();
            k.before = std::mem::replace(&mut k.running, version.to_string());
        }
    });
    updated
}

// ---------------- looking ----------------

enum FetchError {
    /// Nothing published yet (or GitHub doesn't show it to everyone).
    None,
    Other(String),
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_recv_body(Some(Duration::from_secs(20 * 60)))
        .user_agent("Perihelion updater")
        .build()
        .into()
}

fn why(error: &ureq::Error) -> String {
    match error {
        ureq::Error::StatusCode(403 | 429) => "GitHub is limiting requests from your connection. Try again in an hour or so.".into(),
        ureq::Error::StatusCode(404 | 410) => "GitHub doesn't have this version's file any more. Check for updates again.".into(),
        ureq::Error::StatusCode(code) => format!("GitHub is having trouble (error {code}). Try again in a while."),
        other => format!("Couldn't reach GitHub ({other})."),
    }
}

fn fetch_latest() -> Result<Value, FetchError> {
    let mut res = agent().get(&overridable("PERIHELION_UPDATE_FEED", LATEST)).header("Accept", "application/vnd.github+json").call().map_err(|e| match e {
        ureq::Error::StatusCode(404) => FetchError::None,
        e => FetchError::Other(why(&e)),
    })?;
    let bytes = res.body_mut().with_config().limit(MAX_JSON).read_to_vec().map_err(|e| FetchError::Other(why(&e)))?;
    serde_json::from_slice(&bytes).map_err(|_| FetchError::Other("GitHub's answer made no sense. Try again in a while.".into()))
}

fn look(have: &Bundle) -> Status {
    let status = |phase, reason: String, found| Status { phase, reason, found, ..Default::default() };
    match fetch_latest() {
        Err(FetchError::None) => status(Phase::Unavailable, "No release of Perihelion has been published yet.".into(), None),
        Err(FetchError::Other(reason)) => status(Phase::Unavailable, reason, None),
        Ok(release) => match newer(&release, have.build) {
            None => status(Phase::Current, String::new(), None),
            Some((found, _)) if !ours(&found.url, &overridable("PERIHELION_UPDATE_DOWNLOADS", DOWNLOADS)) => {
                status(Phase::Unavailable, format!("Perihelion {} is out, but its file isn't among Perihelion's releases, so it wasn't trusted.", found.version), None)
            }
            Some((found, needs)) if !runs_on(&needs, &macos_version()) => status(
                Phase::Blocked,
                format!("This version needs macOS {needs} or later. Yours keeps working, but gets no more updates."),
                Some(found),
            ),
            Some((found, _)) => match stuck(&have.path) {
                Some(reason) => status(Phase::Blocked, reason, Some(found)),
                None => status(Phase::Available, String::new(), Some(found)),
            },
        },
    }
}

/// The window to speak in: the one you're using, else any.
fn front(app: &AppHandle) -> Option<String> {
    let windows = app.windows();
    let ours = || windows.iter().filter(|(label, _)| label.starts_with("main"));
    ours().find(|(_, w)| w.is_focused().unwrap_or(false)).or_else(|| ours().min_by_key(|(l, _)| l.to_string())).map(|(l, _)| l.clone())
}

/// Looks for a newer release. By itself (`manual` false) that's at most every
/// six hours however many windows ask, and never from a copy built on this
/// computer, which may well be newer than the release.
#[tauri::command]
pub fn update_check(app: AppHandle, manual: bool, fetch: bool) {
    let Some(have) = this_copy() else {
        if manual {
            set(&app, |i| i.status = Status { phase: Phase::Unavailable, reason: "This Perihelion runs from its source, so it's updated with git.".into(), ..Default::default() });
        }
        return;
    };
    {
        let state = app.state::<Updates>();
        let mut inner = state.lock();
        let busy = matches!(inner.status.phase, Phase::Checking | Phase::Downloading);
        let soon = !manual && (have.build == 0 || inner.looked.is_some_and(|t| t.elapsed() < EVERY));
        if busy || soon {
            return;
        }
        inner.looked = Some(Instant::now());
    }
    set(&app, |i| i.status = Status { phase: Phase::Checking, found: i.status.found.take(), ..Default::default() });
    std::thread::spawn(move || {
        let result = look(have);
        let build = result.found.as_ref().map_or(0, |f| f.build);
        let available = result.phase == Phase::Available;
        let mut fresh = false;
        set(&app, |i| {
            // Offline, or nothing newer than what's waiting to go in: that still is.
            i.status = match &i.staged {
                Some((_, staged)) if !(available && build > staged.build) => Status { phase: Phase::Ready, found: Some(staged.clone()), on_quit: true, ..Default::default() },
                _ => {
                    fresh = available;
                    result
                }
            };
        });
        if !fresh || manual || read_kept(&kept_path()).skipped == build {
            return;
        }
        if fetch {
            start(app, true);
        } else if let Some(window) = front(&app) {
            let _ = app.emit("update-offer", window);
        }
    });
}

// ---------------- fetching ----------------

#[tauri::command]
pub fn update_start(app: AppHandle, on_quit: bool) {
    start(app, on_quit);
}

fn start(app: AppHandle, on_quit: bool) {
    let Some(have) = this_copy() else { return };
    let (found, job) = {
        let state = app.state::<Updates>();
        let mut inner = state.lock();
        if !matches!(inner.status.phase, Phase::Available | Phase::Failed) {
            return;
        }
        let Some(found) = inner.status.found.clone() else { return };
        inner.job += 1;
        // Before the lock goes, so a second click finds it already on its way.
        inner.status = Status { phase: Phase::Downloading, found: Some(found.clone()), step: "Connecting to GitHub…".into(), on_quit, ..Default::default() };
        (found, inner.job)
    };
    set(&app, |_| {});
    std::thread::spawn(move || {
        let folder = work_dir(&app).map(|d| d.join(format!("{}-{}-{job}", found.build, std::process::id())));
        let result = folder.clone().and_then(|f| prepare(&app, &found, &f, have, job));
        let wanted = app.state::<Updates>().lock().job == job;
        if !wanted || result.is_err() {
            if let Ok(f) = &folder {
                let _ = std::fs::remove_dir_all(f);
            }
        }
        if !wanted {
            return;
        }
        match result {
            Err(reason) => set(&app, |i| i.status = Status { phase: Phase::Failed, found: Some(found), reason, on_quit, ..Default::default() }),
            Ok(new) => {
                set(&app, |i| {
                    if let Some((old, _)) = i.staged.replace((new, found.clone())) {
                        let _ = old.parent().map(std::fs::remove_dir_all);
                    }
                    i.status = Status { phase: Phase::Ready, found: Some(found), on_quit, ..Default::default() };
                });
                if on_quit {
                    if let Some(window) = front(&app) {
                        let _ = app.emit("update-ready", window);
                    }
                } else {
                    restart(&app);
                }
            }
        }
    });
}

fn progress(app: &AppHandle, job: u64, percent: u8, step: &str) -> Result<(), String> {
    if app.state::<Updates>().lock().job != job {
        return Err("Cancelled".into());
    }
    set(app, |i| {
        i.status.percent = percent;
        i.status.step = step.to_string();
    });
    Ok(())
}

/// Downloads, unpacks and checks a release: the app ready to swap in.
fn prepare(app: &AppHandle, found: &Found, folder: &Path, have: &Bundle, job: u64) -> Result<PathBuf, String> {
    let _ = std::fs::remove_dir_all(folder);
    std::fs::create_dir_all(folder).map_err(|e| format!("Couldn't save it: {e}."))?;
    let archive = folder.join(ASSET);
    let mut tries = 0;
    loop {
        let result = download(&found.url, &archive, found.size, &mut |percent| progress(app, job, percent, &format!("Downloading… {percent}%")));
        match result {
            Ok(()) => break,
            Err((reason, again)) => {
                tries += 1;
                if !again || tries == 4 {
                    return Err(reason);
                }
                progress(app, job, 0, &format!("Trying again ({tries} of 3)…"))?;
                std::thread::sleep(Duration::from_secs(2 * tries));
            }
        }
    }
    progress(app, job, 100, "Checking it…")?;
    let unpacked = folder.join("app");
    std::fs::create_dir_all(&unpacked).map_err(|e| e.to_string())?;
    // ditto keeps the signature's attributes and links intact.
    let (ok, _) = run("/usr/bin/ditto", &["-x", "-k", &archive.to_string_lossy(), &unpacked.to_string_lossy()]);
    let _ = std::fs::remove_file(&archive);
    let new = unpacked.join("Perihelion.app");
    if !ok || !new.is_dir() {
        return Err("The download wasn't a working app. Try again in a while.".into());
    }
    match problem(&new, have, &macos_version(), &run) {
        Some(reason) => Err(format!("The update was refused. {reason}")),
        None => Ok(new),
    }
}

/// The error comes with whether another try is worth it.
fn download(url: &str, to: &Path, size: u64, tell: &mut dyn FnMut(u8) -> Result<(), String>) -> Result<(), (String, bool)> {
    let mut res = agent().get(url).call().map_err(|e| {
        let again = !matches!(e, ureq::Error::StatusCode(400..=499));
        (why(&e), again)
    })?;
    let total = res.body().content_length().unwrap_or(size);
    let mut from = res.body_mut().with_config().limit(MAX_ZIP).reader();
    let mut out = std::fs::File::create(to).map_err(|e| (format!("Couldn't save it: {e}."), false))?;
    let (mut done, mut said) = (0u64, None);
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        let n = from.read(&mut chunk).map_err(|e| (format!("The download stopped: {e}."), true))?;
        if n == 0 {
            break;
        }
        out.write_all(&chunk[..n]).map_err(|e| (format!("Couldn't save it: {e}."), false))?;
        done += n as u64;
        let percent = (done * 100).checked_div(total).unwrap_or(0).min(100) as u8;
        if said != Some(percent) {
            said = Some(percent);
            tell(percent).map_err(|e| (e, false))?;
        }
    }
    if total > 0 && done < total {
        return Err(("The download was cut off.".into(), true));
    }
    Ok(())
}

#[tauri::command]
pub fn update_cancel(app: AppHandle) {
    set(&app, |i| {
        if i.status.phase == Phase::Downloading {
            i.job += 1;
            i.status = Status { phase: Phase::Available, found: i.status.found.take(), ..Default::default() };
        }
    });
}

/// An update that's waiting for Perihelion to quit isn't wanted after all.
#[tauri::command]
pub fn update_discard(app: AppHandle) {
    set(&app, |i| {
        if let Some((path, found)) = i.staged.take() {
            let _ = path.parent().map(std::fs::remove_dir_all);
            i.closing = None;
            i.status = Status { phase: Phase::Available, found: Some(found), ..Default::default() };
        }
    });
}

#[tauri::command]
pub fn update_skip(app: AppHandle) {
    let build = app.state::<Updates>().lock().status.found.as_ref().map_or(0, |f| f.build);
    change_kept(&kept_path(), |k| k.skipped = build);
    set(&app, |i| i.status = Status::default());
}

// ---------------- restarting ----------------

/// Asks every window to save first; Perihelion quits once they've all said yes.
fn restart(app: &AppHandle) {
    let windows: HashSet<String> = app.windows().into_keys().filter(|l| l.starts_with("main")).collect();
    {
        let state = app.state::<Updates>();
        let mut inner = state.lock();
        if inner.staged.is_none() {
            return;
        }
        inner.closing = Some(windows.clone());
    }
    let _ = app.emit("update-closing", ());
    if windows.is_empty() {
        closed(app, "");
    }
}

#[tauri::command]
pub fn update_restart(app: AppHandle) {
    restart(&app);
}

/// A window's answer to `update-closing`: its work is saved, or you'd rather not restart now.
#[tauri::command]
pub fn update_closing(app: AppHandle, window: tauri::Window, ok: bool) {
    if ok {
        closed(&app, window.label());
    } else {
        // Still waiting to go in, when you quit.
        set(&app, |i| {
            i.closing = None;
            i.status.on_quit = true;
        });
    }
}

/// A window is ready to go, or has gone.
pub fn closed(app: &AppHandle, label: &str) {
    let quit = {
        let state = app.state::<Updates>();
        let mut inner = state.lock();
        let Some(waiting) = inner.closing.as_mut() else { return };
        waiting.remove(label);
        let all = waiting.is_empty();
        if all {
            inner.closing = None;
            inner.reopen = true;
        }
        all
    };
    if quit {
        app.exit(0);
    }
}

const STARTED: &str = "started";

fn swap_args(pid: u32, here: &Path, new: &Path, work: &Path, reopen: bool, codesign: &str, open: &str, patience: u32) -> Vec<String> {
    let text = |p: &Path| p.to_string_lossy().into_owned();
    vec![
        "-c".into(),
        SWAP.into(),
        pid.to_string(),
        text(here),
        text(new),
        text(&work.join("old.app")),
        text(&work.join(STARTED)),
        REQUIREMENT.into(),
        if reopen { "open".into() } else { String::new() },
        codesign.into(),
        open.into(),
        patience.to_string(),
    ]
}

/// Perihelion is quitting: what's waiting goes in once this process has gone.
pub fn on_exit(app: &AppHandle) {
    let (staged, reopen) = {
        let state = app.state::<Updates>();
        let mut inner = state.lock();
        (inner.staged.take(), inner.reopen)
    };
    let (Some((new, _)), Some(have), Ok(work)) = (staged, this_copy(), work_dir(app)) else { return };
    let mut command = std::process::Command::new("/bin/sh");
    command
        .args(swap_args(
            std::process::id(),
            &have.path,
            &new,
            &work,
            reopen,
            &overridable("PERIHELION_UPDATE_CODESIGN", "/usr/bin/codesign"),
            &overridable("PERIHELION_UPDATE_OPEN", "/usr/bin/open"),
            450,
        ))
        .current_dir("/")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut command, 0);
    if let Err(e) = command.spawn() {
        eprintln!("Couldn't install the update: {e}");
    }
}

/// Once Perihelion has been running a few seconds, says so (a swap is waiting to
/// hear it, or puts the old copy back); a while later, clears what it left.
pub fn installed(app: &AppHandle) {
    if this_copy().is_none() {
        return;
    }
    let Ok(work) = work_dir(app) else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        if work.is_dir() {
            let _ = std::fs::write(work.join(STARTED), b"");
        }
        std::thread::sleep(Duration::from_secs(115));
        let state = app.state::<Updates>();
        let inner = state.lock();
        // Not under an update that's coming down, or waiting to go in.
        if inner.staged.is_none() && inner.status.phase != Phase::Downloading {
            let _ = std::fs::remove_dir_all(&work);
        }
    });
}

// ---------------- the interface's other questions ----------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    /// "" when it runs from its source.
    version: String,
    build: u64,
    before: String,
    /// True once, in the first window after an update.
    updated: bool,
    seen_version: String,
    seen: Vec<String>,
    status: Status,
}

#[tauri::command]
pub fn update_info(app: AppHandle) -> Info {
    let (version, build) = this_copy().map(|c| (c.version.clone(), c.build)).unwrap_or_default();
    let updated = build > 0 && note_version(&kept_path(), &version);
    let kept = read_kept(&kept_path());
    let status = app.state::<Updates>().lock().status.clone();
    Info { version, build, before: kept.before, updated, seen_version: kept.seen_version, seen: kept.seen, status }
}

#[tauri::command]
pub fn update_seen(version: String, area: String) {
    change_kept(&kept_path(), |k| {
        if k.seen_version != version {
            k.seen_version = version;
            k.seen.clear();
        }
        if !k.seen.contains(&area) {
            k.seen.push(area);
        }
    });
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use serde_json::json;

    fn release(tag: &str) -> Value {
        json!({ "tag_name": tag, "name": "Perihelion 26.1.2.0", "body": "## Editor\n- Better\n\n<!-- needs macOS 12.3 -->",
                "assets": [{ "name": "Perihelion.dmg" }, { "name": "Perihelion.zip", "size": 9, "browser_download_url": format!("{DOWNLOADS}{tag}/Perihelion.zip") }] })
    }

    fn app(at: &Path, id: &str, build: &str, says: &str) -> PathBuf {
        std::fs::create_dir_all(at.join("Contents/MacOS")).unwrap();
        let plist = format!("<plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>{id}</string><key>CFBundleShortVersionString</key><string>26.1.0.0</string><key>CFBundleVersion</key><string>{build}</string><key>LSMinimumSystemVersion</key><string>11.0</string></dict></plist>");
        std::fs::write(at.join("Contents/Info.plist"), plist).unwrap();
        std::fs::write(at.join("Contents/MacOS/says"), says).unwrap();
        at.to_path_buf()
    }

    #[test]
    fn a_newer_release_is_one_with_a_later_build_and_its_own_zip() {
        let (found, needs) = newer(&release("release-202612281306"), 202612010000).unwrap();
        assert_eq!((found.version.as_str(), found.build, needs.as_str(), found.notes.as_str()), ("26.1.2.0", 202612281306, "12.3", "## Editor\n- Better"));
        assert!(newer(&release("release-202612281306"), 202612281306).is_none());
        for tag in ["v1.0", "release-", "release-1.2", "202612281306"] {
            assert!(newer(&release(tag), 0).is_none(), "{tag}");
        }
        assert!(ours(&found.url, DOWNLOADS) && ours(&found.url.replace("MasonKimball05/Perihelion", "masonkimball05/perihelion"), DOWNLOADS));
        for url in ["https://example.com/Perihelion.zip", "https://github.com/someone/Perihelion/releases/download/x/Perihelion.zip", ""] {
            assert!(!ours(url, DOWNLOADS), "{url}");
        }
        assert!(newer(&json!({ "message": "Not Found" }), 0).is_none());
    }

    #[test]
    fn a_local_build_has_no_build_number_and_macos_versions_compare() {
        assert_eq!((build_number("0.1.0"), build_number(""), build_number("202612281306")), (0, 0, 202612281306));
        assert!(runs_on("11.0", "27.2") && runs_on("27.2", "27.2.0") && runs_on("", "11") && runs_on("13", ""));
        assert!(!runs_on("28.0", "27.2") && !runs_on("27.2.1", "27.2"));
    }

    #[test]
    fn only_an_app_macos_vouches_for_goes_in() {
        let dir = tempfile::tempdir().unwrap();
        let have = read_bundle(&app(&dir.path().join("Old.app"), "com.x.perihelion", "0.1.0", "")).unwrap();
        let new = app(&dir.path().join("New.app"), "com.x.perihelion", "202612281306", "");
        let yes = |_: &str, _: &[&str]| (true, String::new());
        assert_eq!(problem(&new, &have, "27.2", &yes), None);
        assert!(problem(&new, &have, "10.15", &yes).unwrap().contains("needs macOS 11.0"));
        assert!(problem(&dir.path().join("none.app"), &have, "27.2", &yes).is_some());
        let newer = Bundle { build: 202701010000, ..have.clone() };
        assert!(problem(&new, &newer, "27.2", &yes).unwrap().contains("newer"));
        let other = app(&dir.path().join("Other.app"), "com.x.umbra", "202612281306", "");
        assert!(problem(&other, &have, "27.2", &yes).unwrap().contains("isn't Perihelion"));
        let unsigned = |p: &str, _: &[&str]| (!p.ends_with("codesign"), "bad".into());
        assert!(problem(&new, &have, "27.2", &unsigned).unwrap().contains("signature"));
        let raw = |p: &str, _: &[&str]| (!p.ends_with("spctl"), String::new());
        assert!(problem(&new, &have, "27.2", &raw).unwrap().contains("notarized"));
        // And the real codesign turns down an app that isn't signed by the maker.
        assert!(problem(&new, &have, "27.2", &run).unwrap().contains("signature"));
    }

    struct Swap {
        dir: tempfile::TempDir,
        here: PathBuf,
        new: PathBuf,
    }

    impl Swap {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            // A name a pattern would trip over.
            let here = app(&dir.path().join("Apps/Perihelion (1).app"), "x", "1", "old");
            let new = app(&dir.path().join("work/1/Perihelion.app"), "x", "2", "new");
            Swap { dir, here, new }
        }
        fn script(&self, name: &str, body: &str) -> String {
            use std::os::unix::fs::PermissionsExt;
            let p = self.dir.path().join(name);
            std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            p.to_string_lossy().into_owned()
        }
        /// Runs it as if process `pid` were quitting; what's then in place, and how often it was opened.
        fn go(&self, reopen: bool, codesign: &str, starts: bool) -> (String, usize) {
            let work = self.dir.path().join("work");
            let (log, mark) = (self.dir.path().join("opened"), work.join(STARTED));
            let mut open = format!("echo x >> '{}'", log.display());
            if starts {
                open += &format!("; touch '{}'", mark.display());
            }
            let open = self.script("open", &open);
            // A process that has already gone.
            let mut gone = std::process::Command::new("/usr/bin/true").spawn().unwrap();
            gone.wait().unwrap();
            let args = swap_args(gone.id(), &self.here, &self.new, &work, reopen, codesign, &open, 5);
            assert!(std::process::Command::new("/bin/sh").args(args).status().unwrap().success());
            assert!(!self.dir.path().join("Apps/.perihelion-new.app").exists() && !self.dir.path().join("Apps/.perihelion-old.app").exists());
            let said = std::fs::read_to_string(self.here.join("Contents/MacOS/says")).unwrap();
            (said, std::fs::read_to_string(log).unwrap_or_default().lines().count())
        }
    }

    #[test]
    fn the_new_copy_goes_in_when_perihelion_quits() {
        assert_eq!(Swap::new().go(false, "/usr/bin/true", false), ("new".into(), 0));
        assert_eq!(Swap::new().go(true, "/usr/bin/true", true), ("new".into(), 1));
    }

    #[test]
    fn a_copy_that_fails_its_check_or_never_starts_leaves_the_old_one() {
        assert_eq!(Swap::new().go(false, "/usr/bin/false", false), ("old".into(), 0));
        assert_eq!(Swap::new().go(true, "/usr/bin/false", false), ("old".into(), 1)); // opened again
        assert_eq!(Swap::new().go(true, "/usr/bin/true", false), ("old".into(), 2)); // tried, put back, opened
    }

    #[test]
    fn remembers_which_version_it_was_updated_from() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a/updates.json");
        assert!(!note_version(&path, "26.1.0.0")); // the first time: no telling
        assert!(!note_version(&path, "26.1.0.0"));
        assert!(note_version(&path, "26.1.1.0"));
        assert!(!note_version(&path, "26.1.1.0"));
        assert_eq!(read_kept(&path).before, "26.1.0.0");
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(read_kept(&path), Kept::default());
    }
}
