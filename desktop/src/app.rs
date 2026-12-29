use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, Result};
use eframe::egui::{
    self, Align, Color32, Key, Layout, Rect, Sense, Stroke, TextureHandle, Ui, pos2, vec2,
};

use crate::{
    camera::{Camera, Event as CameraEvent},
    guided,
    library::{Book, Library, now, read_json, write_json},
    pairing::{self, Command, Event, Paired, Pairing, Position},
    reader::{Action, PageTurn, Reader, region},
    theme::*,
    worker::{PeerImport, Reply, Task, Worker},
};

const SERVICE: &str = "https://folio-comic-reader.pages.dev";

struct Conflict {
    id: String,
    local: usize,
    remote: usize,
}

pub struct Folio {
    library: Library,
    worker: Worker,
    books: Vec<Book>,
    covers: HashMap<String, TextureHandle>,
    mark: TextureHandle,
    orbit: TextureHandle,
    icons: TextureHandle,
    reader: Option<Reader>,
    panel_cache: VecDeque<(String, usize, Option<guided::Layout>)>,
    focus_book: Option<String>,
    ticket: u64,
    active_import: Arc<AtomicBool>,
    pending_imports: usize,
    open_imported: bool,
    notice: Option<String>,
    help: bool,
    remove: Option<String>,
    jump: Option<usize>,
    pairing: Option<Pairing>,
    paired: Option<Paired>,
    pairing_dialog: bool,
    pairing_status: String,
    progress_status: String,
    pairing_code: String,
    invite: Option<(String, TextureHandle)>,
    confirmation: Option<String>,
    camera: Option<Camera>,
    camera_preview: Option<TextureHandle>,
    conflicts: VecDeque<Conflict>,
}

impl Folio {
    pub fn new(ctx: &egui::Context, paths: Vec<PathBuf>) -> Result<Self> {
        install(ctx);
        let root = std::env::var_os("FOLIO_DATA_DIR")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("LOCALAPPDATA").map(|base| PathBuf::from(base).join("Folio"))
            })
            .context("Could not find the Windows app data folder")?;
        let library = Library::open(root)?;
        let service = std::env::var("FOLIO_SYNC_ORIGIN").unwrap_or_else(|_| SERVICE.into());
        Self::with_library(ctx, paths, library, &service)
    }

    fn with_library(
        ctx: &egui::Context,
        paths: Vec<PathBuf>,
        library: Library,
        service: &str,
    ) -> Result<Self> {
        let books = library.list()?;
        let pair_file = library.root().join("paired.json");
        let (paired, initial_notice) = if pair_file.exists() {
            match read_json::<Option<Paired>>(&pair_file) {
                Ok(None) => (None, None),
                Ok(Some(pair))
                    if pair.secret.len() == 64
                        && pair
                            .secret
                            .bytes()
                            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) =>
                {
                    (Some(pair), None)
                }
                _ => (
                    None,
                    Some(
                        "Could not read saved device pairing. Pair your devices again to sync."
                            .into(),
                    ),
                ),
            }
        } else {
            (None, None)
        };
        let (pairing, pairing_status) = match Pairing::new(service, library.root(), paired.clone())
        {
            Ok(pairing) => (Some(pairing), String::new()),
            Err(error) => (None, format!("Device sync is unavailable. {error}")),
        };
        let mark = texture(
            ctx,
            "folio-mark",
            &image::load_from_memory(include_bytes!("../assets/mark.png"))?.into_rgba8(),
        );
        let orbit = texture(
            ctx,
            "folio-orbit",
            &image::load_from_memory(include_bytes!("../assets/orbit.png"))?.into_rgba8(),
        );
        let icons = texture(
            ctx,
            "folio-icons",
            &image::load_from_memory(include_bytes!("../assets/lucide.png"))?.into_rgba8(),
        );
        let worker = Worker::start(ctx, library.clone());
        let mut app = Self {
            library,
            worker,
            books,
            covers: HashMap::new(),
            mark,
            orbit,
            icons,
            reader: None,
            panel_cache: VecDeque::new(),
            focus_book: None,
            ticket: 0,
            active_import: Arc::new(AtomicBool::new(true)),
            pending_imports: 0,
            open_imported: paths.len() == 1,
            notice: initial_notice,
            help: false,
            remove: None,
            jump: None,
            pairing,
            paired,
            pairing_dialog: false,
            pairing_status,
            progress_status: String::new(),
            pairing_code: String::new(),
            invite: None,
            confirmation: None,
            camera: None,
            camera_preview: None,
            conflicts: VecDeque::new(),
        };
        app.publish_library();
        for path in paths {
            app.queue_import(path, None);
        }
        Ok(app)
    }

    fn next_ticket(&mut self) -> u64 {
        self.ticket += 1;
        self.ticket
    }

    fn send(&self, command: Command) {
        if let Some(pairing) = &self.pairing {
            pairing.send(command);
        }
    }

    fn publish_progress(&self) {
        self.send(Command::SyncProgress {
            books: self
                .books
                .iter()
                .map(|book| Position {
                    id: book.id.clone(),
                    index: book.page,
                    count: book.pages,
                })
                .collect(),
            open: self.reader.as_ref().map(|reader| reader.book.id.clone()),
        });
    }

    fn publish_library(&self) {
        self.send(Command::UpdateLibrary(
            self.books
                .iter()
                .map(|book| pairing::Book {
                    id: book.id.clone(),
                    title: book.title.clone(),
                    format: book.format.clone(),
                    path: self.library.source(book),
                    size: book.size,
                })
                .collect(),
        ));
        self.publish_progress();
    }

    fn queue_import(&mut self, path: PathBuf, peer: Option<PeerImport>) {
        if !self.active_import.load(Ordering::Relaxed) {
            self.active_import = Arc::new(AtomicBool::new(true));
        }
        let staged = peer.as_ref().map(|peer| peer.file.path().to_path_buf());
        let task = Task::Import {
            path,
            active: if peer.is_some() {
                Arc::new(AtomicBool::new(true))
            } else {
                self.active_import.clone()
            },
            peer,
        };
        if self.worker.jobs.send(task).is_ok() {
            self.pending_imports += 1;
        } else {
            if let Some(path) = staged {
                self.send(Command::ImportResult {
                    path,
                    error: Some("Could not start the import".into()),
                });
            }
            self.notice = Some("Could not start the import".into());
        }
    }

    fn open(&mut self, id: &str) {
        if let Some(book) = self.books.iter().find(|book| book.id == id).cloned() {
            let page = book.page;
            self.reader = Some(Reader::new(book, false));
            self.show_page(page, false);
            self.publish_progress();
        }
    }

    fn show_page(&mut self, page: usize, from_end: bool) {
        let ticket = self.next_ticket();
        if let Some(reader) = &mut self.reader {
            if page >= reader.book.pages {
                return;
            }
            reader.ticket = ticket;
            reader.guide_ticket = ticket;
            reader.pending = true;
            reader.detecting = false;
            reader.error = None;
            reader.paused = None;
            reader.requested = Some(PageTurn {
                page,
                from_end,
                image: None,
            });
            if self
                .worker
                .jobs
                .send(Task::Render {
                    ticket,
                    book: reader.book.clone(),
                    page,
                })
                .is_err()
            {
                reader.pending = false;
                reader.requested = None;
                let error = "Could not start the reader".to_owned();
                reader.error = Some(error.clone());
                self.notice = Some(error);
            }
        }
    }

    fn detect(&mut self, ctx: &egui::Context) {
        let ticket = self.next_ticket();
        let Some(reader) = &mut self.reader else {
            return;
        };
        reader.guide_ticket = ticket;
        let page = reader
            .requested
            .as_ref()
            .map_or(reader.page, |target| target.page);
        if let Some((_, _, layout)) = self
            .panel_cache
            .iter()
            .find(|(id, index, _)| *id == reader.book.id && *index == page)
        {
            self.present(ctx, layout.clone());
            return;
        }
        let image = match &reader.requested {
            Some(next) => &next.image,
            None => &reader.image,
        };
        reader.detecting = image
            .as_ref()
            .is_some_and(|image| self.worker.guidance.send((ticket, image.clone())).is_ok());
        if !reader.detecting {
            self.present(ctx, None);
        }
    }

    fn present(&mut self, ctx: &egui::Context, layout: Option<guided::Layout>) {
        let Some(reader) = &mut self.reader else {
            return;
        };
        reader.detecting = false;
        let resume = if reader.guided {
            reader.paused.take()
        } else {
            None
        };
        reader.layout = layout;
        reader.order_panels();
        let target = reader.requested.take();
        reader.panel = resume
            .unwrap_or_else(|| {
                if target.as_ref().is_some_and(|target| target.from_end) {
                    reader.panels.len().saturating_sub(1)
                } else {
                    0
                }
            })
            .min(reader.panels.len().saturating_sub(1));
        reader.reset_view();
        if let Some(target) = target
            && let Some(image) = target.image
        {
            reader.page = target.page;
            reader.present(ctx, image);
            if let Some(book) = self.books.iter_mut().find(|book| book.id == reader.book.id) {
                book.page = reader.page;
                book.selected_at = now();
                if let Err(error) = self.library.save(book) {
                    self.notice = Some(format!("Could not save your place. {error:#}"));
                }
            }
            self.publish_progress();
        }
    }

    fn action(&mut self, ctx: &egui::Context, action: Action) {
        let Some(reader) = &mut self.reader else {
            return;
        };
        match action {
            Action::Library => {
                self.focus_book = Some(reader.book.id.clone());
                self.reader = None;
                let _ = self.worker.jobs.send(Task::Close);
                self.books.sort_by(|a, b| {
                    b.selected_at
                        .cmp(&a.selected_at)
                        .then_with(|| a.title.cmp(&b.title))
                });
                self.publish_progress();
            }
            Action::Direction => {
                reader.book.rtl = !reader.book.rtl;
                if let Some(book) = self.books.iter_mut().find(|book| book.id == reader.book.id) {
                    book.rtl = reader.book.rtl;
                    if let Err(error) = self.library.save(book) {
                        self.notice = Some(format!("Could not save reading direction. {error:#}"));
                    }
                }
                reader.paused = None;
                let current = reader.panels.get(reader.panel).copied();
                reader.order_panels();
                reader.panel = current
                    .and_then(|panel| {
                        reader
                            .panels
                            .iter()
                            .position(|candidate| *candidate == panel)
                    })
                    .unwrap_or(0);
            }
            Action::Guide => {
                if reader.pending {
                    return;
                }
                reader.guided = !reader.guided;
                if reader.guided {
                    self.detect(ctx);
                } else {
                    if reader.requested.is_none() && !reader.detecting {
                        reader.paused = Some(reader.panel);
                    }
                    self.present(ctx, None);
                }
            }
            Action::Jump => {
                if !reader.pending {
                    self.jump = Some(reader.page + 1);
                }
            }
            Action::Turn(delta) => {
                if reader.pending || reader.detecting {
                    return;
                }
                let amount = delta as isize;
                if let Some(panel) = reader
                    .panel
                    .checked_add_signed(amount)
                    .filter(|panel| *panel < reader.panels.len())
                {
                    reader.panel = panel;
                    reader.reset_view();
                } else if let Some(page) = reader
                    .page
                    .checked_add_signed(amount)
                    .filter(|page| *page < reader.book.pages)
                {
                    self.show_page(page, delta < 0);
                }
            }
            Action::Fit => {
                if !reader.pending && !reader.detecting {
                    reader.reset_view();
                }
            }
            Action::Zoom(amount) => {
                if !reader.pending && !reader.detecting {
                    reader.zoom(amount);
                }
            }
        }
    }

    fn replies(&mut self, ctx: &egui::Context) {
        while let Ok(reply) = self.worker.results.try_recv() {
            match reply {
                Reply::Imported { result, peer } => {
                    self.pending_imports = self.pending_imports.saturating_sub(1);
                    let error = result.as_ref().err().map(|error| format!("{error:#}"));
                    if let Some(path) = &peer {
                        self.send(Command::ImportResult {
                            path: path.clone(),
                            error: error.clone(),
                        });
                    }
                    match result {
                        Ok(book) => {
                            let id = book.id.clone();
                            if self.books.iter().all(|saved| saved.id != id) {
                                self.books.insert(0, book);
                            }
                            self.publish_library();
                            if self.open_imported && peer.is_none() {
                                self.open_imported = false;
                                self.open(&id);
                            }
                        }
                        Err(error) => {
                            self.notice = Some(format!("{error:#}"));
                        }
                    }
                }
                Reply::Rendered { ticket, result } => {
                    let Some(reader) = &mut self.reader else {
                        continue;
                    };
                    if reader.ticket != ticket {
                        continue;
                    }
                    reader.pending = false;
                    match result {
                        Ok(image) => {
                            let Some(target) = &mut reader.requested else {
                                continue;
                            };
                            target.image = Some(image);
                            if reader.guided {
                                self.detect(ctx);
                            } else {
                                self.present(ctx, None);
                            }
                        }
                        Err(error) => {
                            reader.requested = None;
                            self.notice = Some(format!("Could not open this page. {error:#}"));
                            if reader.image.is_none() {
                                self.action(ctx, Action::Library);
                            }
                        }
                    }
                }
            }
        }
        while let Ok((ticket, layout)) = self.worker.panels.try_recv() {
            if let Some(reader) = &self.reader
                && reader.detecting
                && reader.guide_ticket == ticket
            {
                if self.panel_cache.len() >= 96 {
                    self.panel_cache.pop_front();
                }
                let page = reader
                    .requested
                    .as_ref()
                    .map_or(reader.page, |target| target.page);
                self.panel_cache
                    .push_back((reader.book.id.clone(), page, layout.clone()));
                self.present(ctx, layout);
            }
        }
    }

    fn pairing_events(&mut self, ctx: &egui::Context) {
        while let Some(event) = self.pairing.as_ref().and_then(Pairing::try_recv) {
            match event {
                Event::Invite(code) => match qr_texture(ctx, &code) {
                    Ok(qr) => self.invite = Some((code, qr)),
                    Err(error) => {
                        self.pairing_status = format!("Could not display pairing QR. {error}")
                    }
                },
                Event::Confirmation(code) => {
                    self.confirmation = Some(code);
                    self.invite = None;
                }
                Event::Status(status) => {
                    if status.starts_with("Pairing expired")
                        || status.starts_with("Pairing interrupted")
                    {
                        self.invite = None;
                        self.confirmation = None;
                    }
                    self.pairing_status = status;
                }
                Event::Bound(paired) => {
                    self.paired = paired;
                    self.confirmation = None;
                    self.invite = None;
                    self.conflicts.clear();
                    if let Err(error) =
                        write_json(&self.library.root().join("paired.json"), &self.paired)
                    {
                        self.notice = Some(format!("Could not save device pairing. {error:#}"));
                    }
                    self.publish_library();
                }
                Event::Received { id, file, title } => {
                    self.queue_import(
                        file.path().to_path_buf(),
                        Some(PeerImport { id, title, file }),
                    );
                }
                Event::Progress {
                    id,
                    previous,
                    index,
                    receipt,
                } => {
                    let is_open = self
                        .reader
                        .as_ref()
                        .is_some_and(|reader| reader.book.id == id);
                    let applied = if !is_open
                        && let Some(book) = self.books.iter_mut().find(|book| {
                            book.id == id && book.page == previous && index < book.pages
                        }) {
                        let mut updated = book.clone();
                        updated.page = index;
                        match self.library.save(&updated) {
                            Ok(()) => {
                                *book = updated;
                                true
                            }
                            Err(error) => {
                                self.notice =
                                    Some(format!("Could not save the synced page. {error:#}"));
                                false
                            }
                        }
                    } else {
                        false
                    };
                    if applied {
                        self.publish_progress();
                    }
                    self.send(Command::ProgressApplied {
                        id,
                        receipt,
                        applied,
                    });
                }
                Event::Conflict { id, local, remote } => {
                    if let Some(existing) =
                        self.conflicts.iter_mut().find(|conflict| conflict.id == id)
                    {
                        *existing = Conflict { id, local, remote };
                    } else {
                        self.conflicts.push_back(Conflict { id, local, remote });
                    }
                }
                Event::ProgressStatus(status) => self.progress_status = status,
            }
        }
        let mut scanned = None;
        while let Some(event) = self.camera.as_ref().and_then(Camera::try_recv) {
            match event {
                CameraEvent::Frame(frame) => {
                    self.camera_preview = Some(texture(ctx, "pair-camera", &frame))
                }
                CameraEvent::Code(code) => {
                    scanned = Some(code);
                    break;
                }
                CameraEvent::Error(error) => {
                    self.pairing_status = error;
                    self.camera = None;
                    break;
                }
            }
        }
        if let Some(code) = scanned {
            self.camera = None;
            self.camera_preview = None;
            self.send(Command::Join(code));
        }
    }

    fn shelf(&mut self, ui: &mut Ui) {
        let viewport = ui.max_rect();
        let content_width = (viewport.width() * 0.90).min(1160.0);
        let x = viewport.center().x - content_width / 2.0;
        let header_height = if viewport.width() <= 500.0 {
            66.0
        } else {
            80.0
        };
        ui.painter().rect_filled(viewport, 0, PAPER);
        let line_y = viewport.top() + header_height;
        ui.painter().line_segment(
            [
                pos2(viewport.left(), line_y),
                pos2(viewport.right(), line_y),
            ],
            Stroke::new(1.0, LINE),
        );
        let header =
            Rect::from_min_size(pos2(x, viewport.top()), vec2(content_width, header_height));
        let mut header = region(
            ui,
            "library-header",
            header,
            Layout::left_to_right(Align::Center),
        );
        header.image((self.mark.id(), vec2(34.0, 34.0)));
        header.label(bold("Folio", 27.0, INK).extra_letter_spacing(-1.4));
        header.with_layout(Layout::right_to_left(Align::Center), |ui| {
            fullscreen_button(ui, &self.icons, INK);
            let help = ui
                .add(
                    egui::Button::image(icon(&self.icons, Symbol::Help, 21.0, INK))
                        .min_size(vec2(44.0, 44.0))
                        .frame(false),
                )
                .on_hover_text("Offline reading help");
            help.widget_info(|| {
                egui::WidgetInfo::labeled(egui::Role::Button, true, "Offline reading help")
            });
            if help.clicked() {
                self.help = true;
            }
            let label = if self.paired.is_some() {
                "Device sync"
            } else {
                "Pair devices"
            };
            if ui
                .add(action(label, Color32::TRANSPARENT, PURPLE))
                .clicked()
            {
                self.pairing_dialog = true;
            }
        });

        let start = line_y + (viewport.height() * 0.06).clamp(32.0, 70.0);
        let body = Rect::from_min_max(
            pos2(x, start),
            pos2(x + content_width, viewport.bottom() - 12.0),
        );
        let mut body = region(ui, "library-content", body, Layout::top_down(Align::Min));
        egui::ScrollArea::vertical()
            .auto_shrink([false, false])
            .show(&mut body, |ui| {
                ui.horizontal(|ui| {
                    ui.label(heading(
                        "My library",
                        (viewport.width() * 0.05).clamp(28.0, 44.0),
                    ));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        let label_size = if viewport.width() <= 500.0 {
                            14.0
                        } else {
                            15.0
                        };
                        let import = egui::Button::image_and_text(
                            icon(&self.icons, Symbol::Plus, 21.0, Color32::WHITE),
                            bold("Import comics", label_size, Color32::WHITE),
                        )
                        .min_size(vec2(if label_size == 14.0 { 151.0 } else { 170.0 }, 44.0))
                        .fill(PURPLE)
                        .stroke(Stroke::NONE)
                        .corner_radius(12);
                        if ui.add(import).clicked() && self.pending_imports == 0 {
                            if let Some(paths) = rfd::FileDialog::new()
                                .add_filter("Comics", &["cbz", "cbr", "pdf"])
                                .add_filter("All files", &["*"])
                                .pick_files()
                            {
                                for path in paths {
                                    self.queue_import(path, None);
                                }
                            }
                        }
                    });
                });
                if self.books.is_empty() {
                    let image_width = content_width.min(410.0);
                    ui.vertical_centered(|ui| {
                        ui.add_space((viewport.height() * 0.08).clamp(30.0, 94.0) - 8.0);
                        ui.image((
                            self.orbit.id(),
                            vec2(image_width, image_width * 216.0 / 440.0),
                        ));
                        ui.add_space(18.0);
                        ui.label(heading(
                            "Bring your own comics",
                            (viewport.width() * 0.04).clamp(24.0, 32.0),
                        ));
                        ui.add_space(5.0);
                        ui.label(text(
                            "Drop files here or choose Import comics.\nBooks stay on this device.",
                            16.0,
                            MUTED,
                        ).line_height(Some(26.4)));
                        ui.add_space(14.0);
                        ui.label(
                            bold("CBZ   /   CBR   /   PDF", 13.0, MUTED).extra_letter_spacing(0.78),
                        );
                        ui.add_space(42.0);
                    });
                } else {
                    ui.add_space(29.0);
                    self.book_grid(ui, content_width);
                }
                if self.paired.is_some() && !self.pairing_status.is_empty() {
                    ui.label(text(&self.pairing_status, 14.0, PURPLE));
                }
                if !self.progress_status.is_empty() {
                    ui.label(text(&self.progress_status, 13.0, MUTED));
                }
                if !self.books.is_empty() {
                    ui.label(text("Reader ready offline", 13.0, MUTED));
                    ui.add_space(14.0);
                    ui.label(bold(
                        concat!("Folio ", env!("CARGO_PKG_VERSION")),
                        13.0,
                        MUTED,
                    ));
                }
            });
        if self.books.is_empty() && viewport.height() > 550.0 {
            ui.painter().text(
                pos2(x, viewport.bottom() - 18.0),
                egui::Align2::LEFT_BOTTOM,
                "Reader ready offline",
                egui::FontId::proportional(13.0),
                MUTED,
            );
        }
    }

    fn book_grid(&mut self, ui: &mut Ui, width: f32) {
        let gap = if width < 500.0 { 16.0 } else { 22.0 };
        let columns = ((width + gap) / ((width * 0.43).min(160.0) + gap))
            .floor()
            .max(1.0) as usize;
        let card_width = (width - gap * (columns - 1) as f32) / columns as f32;
        let mut open = None;
        for row in self.books.chunks(columns) {
            ui.horizontal_top(|ui| {
                ui.spacing_mut().item_spacing.x = gap;
                for book in row {
                    ui.allocate_ui_with_layout(
                        vec2(card_width, card_width * 1.5 + 50.0),
                        Layout::top_down(Align::Min),
                        |ui| {
                            let size = vec2(card_width, card_width * 1.5);
                            let (rect, cover) = ui.allocate_exact_size(size, Sense::click());
                            let tex = self.covers.entry(book.id.clone());
                            if let std::collections::hash_map::Entry::Vacant(entry) = tex
                                && ui.is_rect_visible(rect)
                                && let Ok(cover) = self.library.cover(&book.id)
                            {
                                entry.insert(texture(ui.ctx(), &book.id, &cover));
                            }
                            ui.painter()
                                .rect_filled(rect, 5, Color32::from_rgb(235, 232, 239));
                            if let Some(texture) = self.covers.get(&book.id) {
                                let source = texture.resolution_vec2();
                                let factor = (size.x / source.x).min(size.y / source.y);
                                egui::Image::new((texture.id(), source * factor))
                                    .corner_radius(5)
                                    .paint_at(
                                        ui,
                                        Rect::from_center_size(rect.center(), source * factor),
                                    );
                            }
                            let clicked = cover.on_hover_text(&book.title).clicked();
                            let (row, _) =
                                ui.allocate_exact_size(vec2(card_width, 28.0), Sense::hover());
                            let title_area =
                                Rect::from_min_max(row.min, pos2(row.right() - 34.0, row.bottom()));
                            let trash_area =
                                Rect::from_min_max(pos2(row.right() - 32.0, row.top()), row.max);
                            let mut title = region(
                                ui,
                                "book-title",
                                title_area,
                                Layout::left_to_right(Align::Center),
                            );
                            let label = title
                                .add(
                                    egui::Label::new(bold(&book.title, 16.0, INK))
                                        .truncate()
                                        .sense(Sense::click()),
                                )
                                .on_hover_text(&book.title);
                            label.widget_info(|| {
                                egui::WidgetInfo::labeled(egui::Role::Button, true, &book.title)
                            });
                            if self.focus_book.as_ref() == Some(&book.id) {
                                self.focus_book = None;
                                label.request_focus();
                            }
                            if clicked || label.clicked() {
                                open = Some(book.id.clone());
                            }
                            let mut trash = region(
                                ui,
                                "book-remove",
                                trash_area,
                                Layout::right_to_left(Align::Center),
                            );
                            let remove = trash
                                .add(
                                    egui::Button::image(icon(
                                        &self.icons,
                                        Symbol::Trash,
                                        21.0,
                                        INK,
                                    ))
                                    .frame(false),
                                )
                                .on_hover_text("Remove book");
                            remove.widget_info(|| {
                                egui::WidgetInfo::labeled(egui::Role::Button, true, "Remove book")
                            });
                            if remove.clicked() {
                                self.remove = Some(book.id.clone());
                            }
                            ui.label(text(
                                format!(
                                    "{} · {} / {}",
                                    book.format.to_uppercase(),
                                    book.page + 1,
                                    book.pages
                                ),
                                13.0,
                                MUTED,
                            ));
                        },
                    );
                }
            });
            ui.add_space(22.0);
        }
        if let Some(id) = open {
            self.open(&id);
        }
    }

    fn dialogs(&mut self, ctx: &egui::Context) {
        let width = (ctx.content_rect().width() * 0.90).min(440.0) - 56.0;
        if self.help {
            let result = dialog(egui::Id::unique("offline-help")).show(ctx, |ui| {
                ui.set_width(width);
                ui.label(heading("Reading offline", 28.0));
                ui.label(text("Imported comics are available offline. Keep the originals in case you clear Folio’s data. Use Pair devices for direct file transfer and encrypted progress sync.", 16.0, MUTED));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| ui.add(action("Got it", PURPLE, Color32::WHITE)).clicked()).inner
            });
            self.help = !(result.inner || result.should_close());
        }
        if let Some(id) = self.remove.clone() {
            let title = self
                .books
                .iter()
                .find(|book| book.id == id)
                .map_or("this comic", |book| &book.title);
            let result = dialog(egui::Id::unique("remove-comic")).show(ctx, |ui| {
                ui.set_width(width);
                ui.label(heading("Remove book?", 28.0));
                ui.label(text(
                    format!("{title} and its local progress will be removed from this device."),
                    16.0,
                    MUTED,
                ));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    let remove = ui.add(action("Remove", PURPLE, Color32::WHITE)).clicked();
                    let cancel = ui
                        .add(action("Cancel", Color32::TRANSPARENT, INK))
                        .clicked();
                    (remove, cancel)
                })
                .inner
            });
            if result.inner.0 {
                match self.library.remove(&id) {
                    Ok(()) => {
                        self.books.retain(|book| book.id != id);
                        self.covers.remove(&id);
                        self.publish_library();
                    }
                    Err(error) => {
                        self.notice = Some(format!("Could not remove the comic. {error:#}"));
                    }
                }
            }
            if result.inner.0 || result.inner.1 || result.should_close() {
                self.remove = None;
            }
        }
        if let Some(mut page) = self.jump
            && let Some(reader) = &self.reader
        {
            let count = reader.book.pages;
            let range = if reader.book.rtl {
                count..=1
            } else {
                1..=count
            };
            let result = dialog(egui::Id::unique("page-jump")).show(ctx, |ui| {
                ui.set_width(width);
                ui.label(heading("Go to page", 28.0));
                ui.spacing_mut().slider_width = width - 14.0;
                ui.add(egui::Slider::new(&mut page, range).show_value(false));
                ui.horizontal(|ui| {
                    ui.label("Page");
                    ui.add(egui::DragValue::new(&mut page).range(1..=count));
                    ui.label(format!("of {count}"));
                });
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    let go = ui.add(action("Go", PURPLE, Color32::WHITE)).clicked()
                        || ui.input(|input| input.key_pressed(Key::Enter));
                    let cancel = ui
                        .add(action("Cancel", Color32::TRANSPARENT, INK))
                        .clicked();
                    (go, cancel)
                })
                .inner
            });
            self.jump =
                (!result.inner.0 && !result.inner.1 && !result.should_close()).then_some(page);
            if result.inner.0 && reader.page != page - 1 {
                self.show_page(page - 1, false);
            }
        }
        if self.pairing_dialog {
            self.pair_dialog(ctx, width);
        }
        if !self.pairing_dialog
            && self.jump.is_none()
            && let Some(conflict) = self.conflicts.front()
        {
            let title = self
                .books
                .iter()
                .find(|book| book.id == conflict.id)
                .map_or("this comic", |book| &book.title);
            let result = dialog(egui::Id::unique("sync-conflict")).show(ctx, |ui| {
                ui.set_width(width);
                ui.label(heading("Choose a reading position", 28.0));
                ui.label(text(
                    format!("{title} has different saved pages on your devices."),
                    16.0,
                    MUTED,
                ));
                ui.horizontal(|ui| {
                    let local = ui
                        .add(action(
                            format!("This device: {}", conflict.local + 1),
                            PURPLE,
                            Color32::WHITE,
                        ))
                        .clicked();
                    let remote = ui
                        .add(action(
                            format!("Other device: {}", conflict.remote + 1),
                            Color32::TRANSPARENT,
                            INK,
                        ))
                        .clicked();
                    if local || remote { Some(local) } else { None }
                })
                .inner
            });
            if let Some(keep_local) = result.inner
                && let Some(conflict) = self.conflicts.pop_front()
            {
                self.send(Command::ResolveProgress {
                    id: conflict.id,
                    keep_local,
                });
            } else if result.should_close()
                && let Some(conflict) = self.conflicts.pop_front()
            {
                self.send(Command::ResolveProgress {
                    id: conflict.id,
                    keep_local: false,
                });
            }
        }
    }

    fn pair_dialog(&mut self, ctx: &egui::Context, width: f32) {
        let result = dialog(egui::Id::unique("pair-devices")).show(ctx, |ui| {
            ui.set_width(width);
            egui::ScrollArea::vertical()
                .max_height((ctx.content_rect().height() * 0.90 - 56.0).max(100.0))
                .show(ui, |ui| {
            let close = ui.horizontal(|ui| {
                ui.label(heading("Device sync", 28.0));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| ui.add(action("×", Color32::TRANSPARENT, INK)).on_hover_text("Close sync").clicked()).inner
            }).inner;
            if !self.pairing_status.is_empty() { ui.label(text(&self.pairing_status, 14.0, MUTED)); }
            if let Some(confirm) = &self.confirmation {
                ui.label(text(format!("Confirm this code matches the other device: {confirm}"), 16.0, INK));
                if ui.add(action("Confirm match", PURPLE, Color32::WHITE)).clicked() { self.send(Command::Approve(confirm.clone())); self.confirmation = None; }
            } else if let Some((code, qr)) = &self.invite {
                ui.vertical_centered(|ui| {
                    ui.image((qr.id(), egui::Vec2::splat(width.min(300.0))));
                    if ui.add(action("Copy pairing code", Color32::TRANSPARENT, PURPLE)).clicked() { ctx.copy_text(code.clone()); }
                });
                ui.label(text("On your other device, open Pair devices and scan this QR within five minutes. Keep this code private.", 14.0, MUTED));
                if ui.add(action("Cancel", Color32::TRANSPARENT, INK)).clicked() { self.send(Command::Cancel); self.invite = None; }
            } else if self.paired.is_some() {
                ui.horizontal(|ui| {
                    if ui.add(action("Reconnect", PURPLE, Color32::WHITE)).clicked() { self.send(Command::Reconnect); }
                    if ui.add(action("Unpair", Color32::TRANSPARENT, INK)).clicked() { self.send(Command::Unlink); }
                });
            } else if self.pairing.is_some() {
                ui.label(text("Pair your own devices to copy all comics both ways. Keep Folio open on both devices during transfers. Encrypted reading positions sync through Cloudflare.", 14.0, MUTED));
                ui.horizontal(|ui| {
                    if ui.add(action("Show pairing QR", PURPLE, Color32::WHITE)).clicked() { self.send(Command::Host); }
                    if ui.add(action("Scan QR", Color32::TRANSPARENT, INK)).clicked() {
                        match Camera::start() {
                            Ok(camera) => { self.camera = Some(camera); self.camera_preview = None; self.pairing_status = "Opening camera…".into(); }
                            Err(error) => self.pairing_status = format!("Could not open the camera. {error:#}"),
                        }
                    }
                });
                if self.camera.is_some() {
                    if let Some(preview) = &self.camera_preview {
                        let preview_width = width.min(300.0);
                        ui.image((preview.id(), vec2(preview_width, preview_width * preview.aspect_ratio().recip())));
                    }
                    if ui.add(action("Stop scanning", Color32::TRANSPARENT, INK)).clicked() { self.camera = None; self.camera_preview = None; }
                }
                egui::CollapsingHeader::new("Use a pairing code instead").show(ui, |ui| {
                    let input = ui.add(egui::TextEdit::singleline(&mut self.pairing_code).hint_text("Paste code from other device").desired_width(width));
                    if ui.add(action("Connect", PURPLE, Color32::WHITE)).clicked() || input.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)) {
                        self.send(Command::Join(self.pairing_code.trim().to_owned()));
                    }
                });
            }
            close
                })
                .inner
        });
        if result.inner || result.should_close() {
            if self.paired.is_none() {
                self.send(Command::Cancel);
            }
            self.pairing_dialog = false;
            self.camera = None;
            self.camera_preview = None;
            self.invite = None;
            self.confirmation = None;
        }
    }
}

impl eframe::App for Folio {
    fn ui(&mut self, ui: &mut Ui, _frame: &mut eframe::Frame) {
        let ctx = ui.ctx().clone();
        self.replies(&ctx);
        self.pairing_events(&ctx);
        if self.paired.is_some() || self.pairing_dialog {
            ctx.request_repaint_after(Duration::from_millis(if self.camera.is_some() {
                70
            } else {
                350
            }));
        }
        let files = ctx.input(|input| {
            input
                .raw
                .dropped_files
                .iter()
                .map(|file| file.path().to_path_buf())
                .collect::<Vec<_>>()
        });
        if self.reader.is_none() && self.pending_imports == 0 {
            for file in files {
                self.queue_import(file, None);
            }
        }
        let modal = self.help
            || self.remove.is_some()
            || self.jump.is_some()
            || self.pairing_dialog
            || !self.conflicts.is_empty();
        let fullscreen = fullscreen_shortcut(&ctx, !modal);
        if let Some(reader) = &mut self.reader {
            let key = if modal || fullscreen {
                None
            } else {
                reader.key(ui)
            };
            let action = reader.display(ui, &self.icons).or(key);
            if let Some(action) = action {
                self.action(&ctx, action);
            }
        } else {
            self.shelf(ui);
        }
        self.dialogs(&ctx);
        if self.pending_imports > 0 || self.notice.is_some() {
            egui::Area::new(egui::Id::unique("folio-notice"))
                .anchor(egui::Align2::CENTER_BOTTOM, vec2(0.0, -72.0))
                .order(egui::Order::Foreground)
                .show(&ctx, |ui| {
                    egui::Frame::new()
                        .fill(Color32::from_rgb(36, 34, 56))
                        .corner_radius(12)
                        .inner_margin(12)
                        .show(ui, |ui| {
                            ui.set_max_width((ctx.content_rect().width() * 0.80).min(520.0));
                            ui.horizontal_wrapped(|ui| {
                                if let Some(message) = &self.notice {
                                    ui.label(text(message, 14.0, Color32::WHITE));
                                    if ui
                                        .add(action(
                                            "Dismiss",
                                            Color32::TRANSPARENT,
                                            Color32::WHITE,
                                        ))
                                        .clicked()
                                    {
                                        self.notice = None;
                                    }
                                } else {
                                    ui.spinner();
                                    ui.label(text("Importing comics…", 14.0, Color32::WHITE));
                                    if ui
                                        .add(action("Cancel", Color32::TRANSPARENT, Color32::WHITE))
                                        .clicked()
                                    {
                                        self.active_import.store(false, Ordering::Relaxed);
                                    }
                                }
                            });
                        });
                });
        }
    }
}

fn qr_texture(ctx: &egui::Context, input: &str) -> Result<TextureHandle> {
    use qrcode::{Color, QrCode};
    let qr = QrCode::new(input)?;
    let width = qr.width();
    let mut canvas =
        image::RgbaImage::from_pixel(width as u32 + 4, width as u32 + 4, image::Rgba([255; 4]));
    for y in 0..width {
        for x in 0..width {
            if qr[(x, y)] == Color::Dark {
                canvas.put_pixel(x as u32 + 2, y as u32 + 2, image::Rgba([0, 0, 0, 255]));
            }
        }
    }
    let size = [canvas.width() as usize, canvas.height() as usize];
    Ok(ctx.load_texture(
        "pairing-qr",
        egui::ColorImage::from_rgba_unmultiplied(size, canvas.as_raw()),
        egui::TextureOptions::NEAREST,
    ))
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;
    use crate::{formats::RenderedPage, guided::Panel};

    #[test]
    fn guided_turn_keeps_the_old_panel_until_the_new_crop_is_ready() -> Result<()> {
        let ctx = egui::Context::default();
        let directory = tempfile::TempDir::new()?;
        let library = Library::open(directory.path().to_owned())?;
        let book = Book {
            id: "b".repeat(64),
            title: "Guided sample".into(),
            format: "cbz".into(),
            pages: 3,
            page: 0,
            rtl: false,
            selected_at: 0,
            size: 0,
        };
        std::fs::create_dir_all(library.source(&book).parent().unwrap())?;
        library.save(&book)?;
        let mut app = Folio::with_library(&ctx, Vec::new(), library, "http://127.0.0.1:9")?;
        let (jobs, tasks) = mpsc::channel();
        let (rendered, results) = mpsc::channel();
        let (guidance, scans) = mpsc::channel();
        let (detected, panels) = mpsc::channel();
        app.worker = Worker {
            jobs,
            results,
            guidance,
            panels,
        };
        let page = |color| {
            Arc::new(RenderedPage {
                image: image::RgbaImage::from_pixel(80, 100, image::Rgba(color)),
                animation: None,
                repeat: None,
            })
        };
        let crop = Panel {
            x: 0.1,
            y: 0.2,
            w: 0.6,
            h: 0.3,
        };
        let mut reader = Reader::new(book, true);
        reader.present(&ctx, page([20, 30, 40, 255]));
        reader.panels = vec![crop];
        let old_texture = reader.texture.as_ref().unwrap().id();
        app.reader = Some(reader);

        let painted_crop = |app: &mut Folio| {
            let input = egui::RawInput {
                screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(1100.0, 780.0))),
                ..Default::default()
            };
            let frame = ctx.run_ui(input, |ui| {
                app.reader.as_mut().unwrap().display(ui, &app.icons);
            });
            let texture = app.reader.as_ref().unwrap().texture.as_ref()?.id();
            ctx.tessellate(frame.shapes, frame.pixels_per_point)
                .into_iter()
                .find_map(|primitive| {
                    if let egui::epaint::Primitive::Mesh(mesh) = primitive.primitive
                        && mesh.texture_id == texture
                    {
                        Some((texture, mesh.vertices.first()?.uv))
                    } else {
                        None
                    }
                })
        };
        app.action(&ctx, Action::Turn(1));
        let Task::Render {
            ticket, page: 1, ..
        } = tasks.try_recv()?
        else {
            panic!("Expected page two to decode")
        };
        rendered.send(Reply::Rendered {
            ticket,
            result: Ok(page([60, 70, 80, 255])),
        })?;
        app.replies(&ctx);
        let (scan, _) = scans.try_recv()?;
        assert_eq!(
            painted_crop(&mut app),
            Some((old_texture, pos2(crop.x, crop.y))),
            "decoding the destination must not paint it unframed"
        );
        assert_eq!(app.library.list()?[0].page, 0);

        app.action(&ctx, Action::Turn(1));
        assert!(
            tasks.try_recv().is_err(),
            "another turn must wait for the current scan"
        );
        let other = Panel {
            x: 0.72,
            w: 0.2,
            ..crop
        };
        let layout = guided::Layout::Columns(vec![
            guided::Layout::Panel(crop),
            guided::Layout::Panel(other),
        ]);
        detected.send((scan, Some(layout.clone())))?;
        app.replies(&ctx);
        let (texture, uv) = painted_crop(&mut app).unwrap();
        assert_ne!(texture, old_texture);
        assert_eq!(uv, pos2(crop.x, crop.y));
        assert_eq!(app.library.list()?[0].page, 1);

        app.action(&ctx, Action::Direction);
        assert_eq!(app.reader.as_ref().unwrap().panel, 1);
        assert_eq!(painted_crop(&mut app), Some((texture, uv)));
        app.action(&ctx, Action::Guide);
        assert_eq!(painted_crop(&mut app), Some((texture, pos2(0.0, 0.0))));
        app.action(&ctx, Action::Guide);
        assert_eq!(painted_crop(&mut app), Some((texture, uv)));
        assert!(
            scans.try_recv().is_err(),
            "the current layout should be reused"
        );

        app.action(&ctx, Action::Turn(1));
        let Task::Render {
            ticket, page: 2, ..
        } = tasks.try_recv()?
        else {
            panic!("Expected page three to decode")
        };
        assert_eq!(
            painted_crop(&mut app),
            Some((texture, uv)),
            "keep the previous crop during decoding too"
        );
        rendered.send(Reply::Rendered {
            ticket,
            result: Ok(page([100, 110, 120, 255])),
        })?;
        app.replies(&ctx);
        let (scan, _) = scans.try_recv()?;
        detected.send((scan, None))?;
        app.replies(&ctx);
        assert_eq!(painted_crop(&mut app).unwrap().1, pos2(0.0, 0.0));
        assert_eq!(app.library.list()?[0].page, 2);

        app.action(&ctx, Action::Turn(-1));
        let Task::Render {
            ticket, page: 1, ..
        } = tasks.try_recv()?
        else {
            panic!("Expected page two to decode")
        };
        rendered.send(Reply::Rendered {
            ticket,
            result: Ok(page([60, 70, 80, 255])),
        })?;
        app.replies(&ctx);
        assert_eq!(
            painted_crop(&mut app).unwrap().1,
            pos2(crop.x, crop.y),
            "backwards turns enter on the last panel in RTL order"
        );
        assert!(
            scans.try_recv().is_err(),
            "a previously scanned page should reopen without inference"
        );

        app.show_page(0, false);
        let Task::Render {
            ticket, page: 0, ..
        } = tasks.try_recv()?
        else {
            panic!("Expected page one to decode")
        };
        rendered.send(Reply::Rendered {
            ticket,
            result: Ok(page([20, 30, 40, 255])),
        })?;
        app.replies(&ctx);
        let (scan, _) = scans.try_recv()?;
        app.action(&ctx, Action::Guide);
        detected.send((scan, Some(layout)))?;
        app.replies(&ctx);
        assert_eq!(
            painted_crop(&mut app).unwrap().1,
            pos2(0.0, 0.0),
            "a late scan cannot override Full page"
        );
        assert_eq!(app.library.list()?[0].page, 0);
        Ok(())
    }
}
