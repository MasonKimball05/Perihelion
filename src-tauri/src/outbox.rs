//! Writing to another program without waiting for it.
//!
//! A pipe or a terminal holds only a few kilobytes. Once it's full, a write
//! waits until the program at the other end reads, which a busy dev server may
//! never do. So each one gets a thread that does the waiting, and Perihelion only
//! puts the bytes in its queue.

use std::io::Write;
use std::sync::mpsc::{channel, Sender};

pub struct Outbox(Sender<Vec<u8>>);

impl Outbox {
    pub fn new(mut to: impl Write + Send + 'static) -> Self {
        let (tx, rx) = channel::<Vec<u8>>();
        std::thread::spawn(move || {
            for bytes in rx {
                if to.write_all(&bytes).and_then(|_| to.flush()).is_err() {
                    break; // the program has gone
                }
            }
        });
        Self(tx)
    }

    /// Queues `bytes`, in order. An error means the program had already stopped reading for good.
    pub fn send(&self, bytes: Vec<u8>) -> Result<(), String> {
        self.0.send(bytes).map_err(|_| "it isn't running any more".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::{Duration, Instant};

    /// Takes nothing until it's opened, like a program that isn't reading.
    #[derive(Clone, Default)]
    struct Shut(Arc<(Mutex<(bool, Vec<u8>)>, Condvar)>);

    impl Write for Shut {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            let (lock, opened) = &*self.0;
            let mut s = opened.wait_while(lock.lock().unwrap(), |s| !s.0).unwrap();
            let n = b.len().min(7); // a little at a time, like a full pipe
            s.1.extend_from_slice(&b[..n]);
            Ok(n)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn sending_never_waits_and_everything_arrives_in_order() {
        let shut = Shut::default();
        let out = Outbox::new(shut.clone());
        let started = Instant::now();
        let mut all = Vec::new();
        for i in 0..500 {
            let line = format!("line {i}\n").into_bytes();
            all.extend_from_slice(&line);
            out.send(line).unwrap();
        }
        assert!(started.elapsed() < Duration::from_secs(2));
        let (lock, opened) = &*shut.0;
        assert!(lock.lock().unwrap().1.is_empty());
        lock.lock().unwrap().0 = true;
        opened.notify_all();
        let until = Instant::now() + Duration::from_secs(10);
        while lock.lock().unwrap().1.len() < all.len() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(lock.lock().unwrap().1, all);
    }

    #[test]
    fn says_so_once_the_program_has_gone() {
        struct Gone;
        impl Write for Gone {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let out = Outbox::new(Gone);
        let until = Instant::now() + Duration::from_secs(10);
        while out.send(b"x".to_vec()).is_ok() {
            assert!(Instant::now() < until, "still taking bytes");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
