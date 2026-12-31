//! Output that can't outrun the drawing.
//!
//! A program can print far faster than a terminal draws, and xterm.js throws
//! away what it's given once 50 MB are waiting. So the page says how much it
//! has drawn, and past a limit we stop reading. The pseudo-terminal then fills
//! up and the program waits in its next write, as it would in any terminal.
//!
//! What's read meanwhile goes to the page in one piece, not a message for each
//! small read.

use std::sync::{Arc, Condvar, Mutex};

/// Sent but not drawn yet, past which nothing more is sent. A few screens'
/// worth, so Ctrl-C shows at once, but enough that drawing never runs dry.
/// Has to be more than the page draws before it says so (DRAWN in TerminalPanel.tsx).
const SENT: usize = 400_000;
/// Read but not sent yet, past which nothing more is read.
const READ: usize = 200_000;

#[derive(Default)]
struct State {
    waiting: String,
    /// In JavaScript's units (UTF-16), as the page counts them.
    undrawn: usize,
    /// The program has gone: send what's left.
    ended: bool,
    /// The terminal was closed: nobody wants the rest.
    closed: bool,
}

/// Between the thread that reads a program's output, the one that sends it, and the page.
#[derive(Clone, Default)]
pub struct Flow(Arc<(Mutex<State>, Condvar)>);

impl Flow {
    fn change(&self, f: impl FnOnce(&mut State)) {
        f(&mut self.0 .0.lock().unwrap());
        self.0 .1.notify_all();
    }

    /// Adds what was read, once there's room. False if the terminal was closed.
    pub fn push(&self, text: &str) -> bool {
        let (lock, changed) = &*self.0;
        let mut s = changed.wait_while(lock.lock().unwrap(), |s| s.waiting.len() >= READ && !s.closed).unwrap();
        s.waiting.push_str(text);
        changed.notify_all();
        !s.closed
    }

    /// What to send next, waiting until the page can take it. None when that was all.
    pub fn next(&self) -> Option<String> {
        let (lock, changed) = &*self.0;
        let mut s = changed
            .wait_while(lock.lock().unwrap(), |s| !s.closed && if s.waiting.is_empty() { !s.ended } else { s.undrawn >= SENT })
            .unwrap();
        if s.closed || s.waiting.is_empty() {
            return None;
        }
        let text = std::mem::take(&mut s.waiting);
        s.undrawn += text.encode_utf16().count();
        changed.notify_all();
        Some(text)
    }

    pub fn drawn(&self, n: usize) {
        self.change(|s| s.undrawn = s.undrawn.saturating_sub(n));
    }

    pub fn end(&self) {
        self.change(|s| s.ended = true);
    }

    pub fn close(&self) {
        self.change(|s| s.closed = true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;
    use std::time::Duration;

    const SOON: Duration = Duration::from_secs(5);
    const NOT_YET: Duration = Duration::from_millis(150);

    #[test]
    fn a_program_waits_for_the_page_and_nothing_is_lost() {
        let flow = Flow::default();
        let line = "é✓ a line of output 🚀\n";
        const LINES: usize = 60_000;
        let (reading, read) = channel();
        let from = flow.clone();
        std::thread::spawn(move || {
            for _ in 0..LINES {
                from.push(line);
            }
            from.end();
            reading.send(()).unwrap();
        });
        let (sending, sent) = channel();
        let to = flow.clone();
        std::thread::spawn(move || {
            while let Some(text) = to.next() {
                sending.send(text).unwrap();
            }
        });
        // A page that draws nothing gets so much and no more, and the program is held up.
        let mut all = String::new();
        while let Ok(t) = sent.recv_timeout(NOT_YET) {
            all.push_str(&t);
        }
        assert!(all.len() < 3 * (SENT + READ), "{}", all.len());
        assert!(read.try_recv().is_err());
        // Drawing lets it carry on.
        flow.drawn(all.encode_utf16().count());
        while let Ok(t) = sent.recv_timeout(SOON) {
            flow.drawn(t.encode_utf16().count());
            all.push_str(&t);
        }
        read.recv_timeout(SOON).unwrap();
        assert!(all == line.repeat(LINES));
    }

    #[test]
    fn closing_lets_both_go() {
        let flow = Flow::default();
        let (done, gone) = channel();
        let (a, b, done2) = (flow.clone(), flow.clone(), done.clone());
        std::thread::spawn(move || {
            while a.push(&"x".repeat(1000)) {}
            done.send(()).unwrap();
        });
        std::thread::spawn(move || {
            while b.next().is_some() {}
            done2.send(()).unwrap();
        });
        assert!(gone.recv_timeout(NOT_YET).is_err());
        flow.close();
        gone.recv_timeout(SOON).unwrap();
        gone.recv_timeout(SOON).unwrap();
    }
}
