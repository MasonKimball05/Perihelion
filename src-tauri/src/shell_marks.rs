//! Has the shell say where each command starts and how it ended, with the
//! marks terminals agreed on (OSC 133: A before a prompt, C as a command
//! starts, D and its exit code after it). The panel draws them.
//!
//! Your own startup files are never touched and all still run:
//! - zsh reads .zshenv from ZDOTDIR. Ours is there; it first puts ZDOTDIR back
//!   and runs yours, so every later file is found where zsh always finds it.
//! - bash reads --init-file instead of .bashrc, and a login shell ignores it,
//!   so ours reads what a login shell would.
//!
//! fish (4 and later) says all this by itself. Other shells are left alone.

use std::io;
use std::path::Path;

const ZSHENV: &str = r#"# Written by Perihelion (terminal.marks in its settings). Changes here are lost.
if [[ -n "${PERIHELION_ZDOTDIR+x}" ]]; then
  export ZDOTDIR="$PERIHELION_ZDOTDIR"
  unset PERIHELION_ZDOTDIR
else
  unset ZDOTDIR
fi
[[ -r "${ZDOTDIR-$HOME}/.zshenv" ]] && builtin source "${ZDOTDIR-$HOME}/.zshenv"

if [[ -o interactive ]]; then
  _perihelion_precmd() {
    local code=$?
    [[ -n "$_perihelion_ran" ]] && builtin printf '\e]133;D;%s\a' "$code"
    _perihelion_ran=
    builtin printf '\e]133;A\a'
  }
  _perihelion_preexec() {
    _perihelion_ran=1
    builtin printf '\e]133;C\a'
  }
  typeset -ga precmd_functions preexec_functions
  precmd_functions=(_perihelion_precmd $precmd_functions)
  preexec_functions+=(_perihelion_preexec)
fi
"#;

const BASH_INIT: &str = r#"# Written by Perihelion (terminal.marks in its settings). Changes here are lost.
# What a login shell reads:
[ -r /etc/profile ] && . /etc/profile
if [ -r ~/.bash_profile ]; then . ~/.bash_profile
elif [ -r ~/.bash_login ]; then . ~/.bash_login
elif [ -r ~/.profile ]; then . ~/.profile
fi

_perihelion_prompt() {
  local code=$?
  _perihelion_armed=
  [ -n "$_perihelion_ran" ] && builtin printf '\e]133;D;%s\a' "$code"
  _perihelion_ran=
  builtin printf '\e]133;A\a'
  return "$code"
}
_perihelion_arm() { local code=$?; _perihelion_armed=1; return "$code"; }
# The first command after a prompt. (bash 3.2, which macOS has, knows no PS0.)
_perihelion_start() {
  [ -n "$_perihelion_armed" ] && [ -z "$COMP_LINE" ] || return 0
  case "$1" in _perihelion_*) return 0 ;; esac
  _perihelion_armed=
  _perihelion_ran=1
  builtin printf '\e]133;C\a'
}
# Someone else's DEBUG trap stays: then there are no marks.
if [ -z "$(trap -p DEBUG)" ]; then
  case "$(declare -p PROMPT_COMMAND 2>/dev/null)" in
    "declare -a"*) PROMPT_COMMAND=(_perihelion_prompt "${PROMPT_COMMAND[@]}" _perihelion_arm) ;;
    *) PROMPT_COMMAND="_perihelion_prompt
${PROMPT_COMMAND:-:}
_perihelion_arm" ;;
  esac
  trap '_perihelion_start "$BASH_COMMAND"' DEBUG
fi
"#;

/// What to start the shell with instead, so that it marks its commands.
pub struct Marked {
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

/// `dir` is where the files above are kept, `zdotdir` your own ZDOTDIR if you
/// have one. None for a shell there's nothing to do for.
pub fn prepare(shell: &str, args: &[String], dir: &Path, zdotdir: Option<&str>) -> io::Result<Option<Marked>> {
    if cfg!(windows) {
        return Ok(None);
    }
    Ok(match shell.rsplit('/').next().unwrap_or("") {
        "zsh" => {
            let zsh = dir.join("zsh");
            keep(&zsh, ".zshenv", ZSHENV)?;
            let mut env = vec![("ZDOTDIR".to_string(), zsh.to_string_lossy().into_owned())];
            env.extend(zdotdir.map(|z| ("PERIHELION_ZDOTDIR".to_string(), z.to_string())));
            Some(Marked { args: args.to_vec(), env })
        }
        "bash" => {
            keep(dir, "bash-init.sh", BASH_INIT)?;
            let init = dir.join("bash-init.sh").to_string_lossy().into_owned();
            Some(Marked { args: vec!["--init-file".into(), init, "-i".into()], env: vec![] })
        }
        _ => None,
    })
}

/// Writes the file unless it's there already, as it should be.
fn keep(dir: &Path, name: &str, text: &str) -> io::Result<()> {
    let file = dir.join(name);
    if std::fs::read_to_string(&file).is_ok_and(|now| now == text) {
        return Ok(());
    }
    std::fs::create_dir_all(dir)?;
    // Another window may be starting a shell with it: never leave it half-written.
    let new = dir.join(format!("{name}.{}.new", std::process::id()));
    std::fs::write(&new, text)?;
    std::fs::rename(new, file)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use portable_pty::{native_pty_system, CommandBuilder, PtySize};
    use std::io::{Read, Write};

    /// Types `lines` into a real shell whose home folder has `files`, and returns what it printed.
    fn session(shell: &str, files: &[(&str, &str)], env: &[(&str, &str)], lines: &[&str]) -> Option<String> {
        if !Path::new(shell).exists() {
            return None;
        }
        let home = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let f = home.path().join(name);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, text).unwrap();
        }
        let zdotdir = env.iter().find(|(k, _)| *k == "ZDOTDIR").map(|(_, v)| home.path().join(v).to_string_lossy().into_owned());
        let marked = prepare(shell, &["-l".into()], &home.path().join("ours"), zdotdir.as_deref()).unwrap().unwrap();
        let pair = native_pty_system().openpty(PtySize { rows: 24, cols: 200, pixel_width: 0, pixel_height: 0 }).unwrap();
        let mut cmd = CommandBuilder::new(shell);
        cmd.args(&marked.args);
        cmd.cwd(home.path());
        cmd.env("HOME", home.path());
        cmd.env("TERM", "xterm-256color");
        cmd.env_remove("ZDOTDIR");
        cmd.env_remove("PROMPT_COMMAND");
        for (k, v) in &marked.env {
            cmd.env(k, v);
        }
        let mut child = pair.slave.spawn_command(cmd).unwrap();
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        for l in lines.iter().chain(&["exit"]) {
            writer.write_all(format!("{l}\r").as_bytes()).unwrap();
        }
        let mut out = Vec::new();
        let _ = reader.read_to_end(&mut out);
        let _ = child.wait();
        Some(String::from_utf8_lossy(&out).into_owned())
    }

    /// Just the marks: "A C D;0 A …".
    fn marks(out: &str) -> String {
        out.split("\x1b]133;").skip(1).map(|p| p.split('\x07').next().unwrap()).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn zsh_marks_commands_and_your_files_still_run() {
        let files = [(".zshenv", "E=env\n"), (".zprofile", "P=profile\n"), (".zshrc", "R=rc\n"), (".zlogin", "L=login\n")];
        let Some(out) = session("/bin/zsh", &files, &[], &["echo got-$E-$P-$R-$L-${ZDOTDIR-none}", "", "false"]) else { return };
        assert!(out.contains("got-env-profile-rc-login-none"), "{out}");
        assert_eq!(marks(&out), "A C D;0 A A C D;1 A C", "{out}");
    }

    #[test]
    fn zsh_keeps_your_own_zdotdir() {
        let files = [("z/.zshenv", "E=env\n"), ("z/.zshrc", "R=rc\n")];
        let Some(out) = session("/bin/zsh", &files, &[("ZDOTDIR", "z")], &["echo got-$E-$R-${ZDOTDIR##*/}"]) else { return };
        assert!(out.contains("got-env-rc-z"), "{out}");
    }

    #[test]
    fn bash_marks_commands_and_your_profile_still_runs() {
        let files = [(".bash_profile", "P=profile\nPROMPT_COMMAND='seen=$?'\n")];
        let Some(out) = session("/bin/bash", &files, &[], &["echo got-$P", "", "false", "echo code-$seen"]) else { return };
        assert!(out.contains("got-profile"), "{out}");
        assert!(out.contains("code-1"), "{out}");
        assert_eq!(marks(&out), "A C D;0 A A C D;1 A C D;0 A C", "{out}");
    }

    #[test]
    fn leaves_other_shells_alone() {
        let dir = tempfile::tempdir().unwrap();
        for shell in ["/opt/homebrew/bin/fish", "/bin/sh", "nu"] {
            assert!(prepare(shell, &[], dir.path(), None).unwrap().is_none());
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }
}
