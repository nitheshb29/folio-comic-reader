use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
};

use crate::{
    formats::{Comic, RenderedPage},
    guided::{Layout, detect_layout},
    library::{Book, Library},
};
use anyhow::Result;
use eframe::egui::Context;

pub enum Task {
    Import {
        path: PathBuf,
        peer: Option<PeerImport>,
        active: Arc<AtomicBool>,
    },
    Render {
        ticket: u64,
        book: Book,
        page: usize,
    },
    Close,
}

pub struct PeerImport {
    pub id: String,
    pub title: String,
    pub file: Arc<tempfile::NamedTempFile>,
}

pub enum Reply {
    Imported {
        result: Result<Book>,
        peer: Option<PathBuf>,
    },
    Rendered {
        ticket: u64,
        result: Result<Arc<RenderedPage>>,
    },
}

pub struct Worker {
    pub jobs: Sender<Task>,
    pub results: Receiver<Reply>,
    pub guidance: Sender<(u64, Arc<RenderedPage>)>,
    pub panels: Receiver<(u64, Option<Layout>)>,
}

impl Worker {
    pub fn start(ctx: &Context, library: Library) -> Self {
        let (jobs, pending) = mpsc::channel();
        let (completed, results) = mpsc::channel();
        let repaint = ctx.clone();
        thread::spawn(move || {
            let mut reader: Option<(String, Comic)> = None;
            let mut pages = Vec::<(usize, Arc<RenderedPage>)>::new();
            while let Ok(task) = pending.recv() {
                let reply = match task {
                    Task::Import { path, peer, active } => {
                        let title = peer.as_ref().map(|peer| peer.title.clone());
                        let expected = peer.as_ref().map(|peer| peer.id.as_str());
                        let result = library
                            .import(&path, title, expected, || active.load(Ordering::Relaxed));
                        Reply::Imported {
                            result,
                            peer: peer.map(|peer| peer.file.path().to_path_buf()),
                        }
                    }
                    Task::Render { ticket, book, page } => {
                        let result = (|| {
                            if reader.as_ref().is_none_or(|(id, _)| id != &book.id) {
                                pages.clear();
                                reader =
                                    Some((book.id.clone(), Comic::open(&library.source(&book))?));
                            }
                            if let Some(index) =
                                pages.iter().position(|(cached, _)| *cached == page)
                            {
                                let (_, image) = pages.remove(index);
                                pages.push((page, Arc::clone(&image)));
                                return Ok(image);
                            }
                            let (_, comic) = reader.as_mut().expect("comic loaded");
                            let image = Arc::new(comic.render_page(page, 2400)?);
                            let mut bytes = weight(&image);
                            for (_, previous) in &pages {
                                bytes += weight(previous);
                            }
                            while !pages.is_empty()
                                && (bytes > 72 * 1024 * 1024 || pages.len() >= 3)
                            {
                                bytes -= weight(&pages.remove(0).1);
                            }
                            pages.push((page, Arc::clone(&image)));
                            Ok(image)
                        })();
                        Reply::Rendered { ticket, result }
                    }
                    Task::Close => {
                        reader = None;
                        pages.clear();
                        continue;
                    }
                };
                if completed.send(reply).is_err() {
                    break;
                }
                repaint.request_repaint();
            }
        });

        let (guidance, waiting) = mpsc::channel::<(u64, Arc<RenderedPage>)>();
        let (ready, panels) = mpsc::channel();
        let repaint = ctx.clone();
        thread::spawn(move || {
            while let Ok(first) = waiting.recv() {
                let (ticket, image) = waiting.try_iter().last().unwrap_or(first);
                if ready.send((ticket, detect_layout(&image.image))).is_err() {
                    break;
                }
                repaint.request_repaint();
            }
        });
        Self {
            jobs,
            results,
            guidance,
            panels,
        }
    }
}

fn weight(page: &RenderedPage) -> usize {
    let still = page.image.as_raw().len();
    still
        + page.animation.as_ref().map_or(0, |frames| {
            frames.iter().map(|frame| frame.image.as_raw().len()).sum()
        })
}
