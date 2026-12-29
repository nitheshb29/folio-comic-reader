use std::{sync::Arc, time::Instant};

use crate::{
    formats::RenderedPage,
    guided::{self, Panel},
    library::Book,
    theme::*,
};
use eframe::egui::{
    self, Align, Color32, CursorIcon, Key, Layout, Rect, Sense, Stroke, TextureHandle, Ui,
    UiBuilder, Vec2, pos2, vec2,
};

pub struct Reader {
    pub book: Book,
    pub page: usize,
    pub ticket: u64,
    pub guide_ticket: u64,
    pub pending: bool,
    pub error: Option<String>,
    pub guided: bool,
    pub detecting: bool,
    pub requested: Option<PageTurn>,
    pub layout: Option<guided::Layout>,
    pub panels: Vec<Panel>,
    pub panel: usize,
    pub paused: Option<usize>,
    focus_library: bool,
    pub image: Option<Arc<RenderedPage>>,
    pub texture: Option<TextureHandle>,
    animation_at: Option<Instant>,
    animation_index: usize,
    animation_plays: u32,
    zoom: f32,
    pan: Vec2,
    swipe: Vec2,
    multi_touch: bool,
}

pub struct PageTurn {
    pub page: usize,
    pub from_end: bool,
    pub image: Option<Arc<RenderedPage>>,
}

#[derive(Clone, Copy)]
pub enum Action {
    Library,
    Direction,
    Guide,
    Jump,
    Turn(i32),
    Zoom(f32),
    Fit,
}

impl Reader {
    pub fn new(book: Book, guided: bool) -> Self {
        Self {
            page: book.page,
            book,
            ticket: 0,
            guide_ticket: 0,
            pending: false,
            error: None,
            guided,
            detecting: false,
            requested: None,
            layout: None,
            panels: Vec::new(),
            panel: 0,
            paused: None,
            focus_library: true,
            image: None,
            texture: None,
            animation_at: None,
            animation_index: 0,
            animation_plays: 0,
            zoom: 1.0,
            pan: Vec2::ZERO,
            swipe: Vec2::ZERO,
            multi_touch: false,
        }
    }

    pub fn reset_view(&mut self) {
        self.zoom = 1.0;
        self.pan = Vec2::ZERO;
        self.swipe = Vec2::ZERO;
    }

    pub fn order_panels(&mut self) {
        self.panels = guided::ordered_panels(self.layout.as_ref(), self.book.rtl);
    }

    pub fn present(&mut self, ctx: &egui::Context, page: Arc<RenderedPage>) {
        self.texture = Some(texture(ctx, "comic-page", &page.image));
        self.animation_index = 0;
        self.animation_plays = 0;
        self.animation_at = page
            .animation
            .as_ref()
            .and_then(|frames| frames.first())
            .map(|frame| Instant::now() + frame.delay);
        self.image = Some(page);
    }

    fn animate(&mut self, ctx: &egui::Context) {
        let (Some(page), Some(texture), Some(at)) =
            (&self.image, &mut self.texture, self.animation_at)
        else {
            return;
        };
        let Some(frames) = &page.animation else {
            return;
        };
        let now = Instant::now();
        if now < at {
            ctx.request_repaint_after(at - now);
            return;
        }
        let next = (self.animation_index + 1) % frames.len();
        if next == 0 {
            self.animation_plays = self.animation_plays.saturating_add(1);
            if page
                .repeat
                .is_some_and(|repeat| self.animation_plays >= repeat)
            {
                self.animation_at = None;
                return;
            }
        }
        self.animation_index = next;
        let frame = &frames[next];
        let size = [frame.image.width() as usize, frame.image.height() as usize];
        texture.set(
            egui::ColorImage::from_rgba_unmultiplied(size, frame.image.as_raw()),
            egui::TextureOptions::LINEAR,
        );
        self.animation_at = Some(now + frame.delay);
        ctx.request_repaint_after(frame.delay);
    }

    pub fn zoom(&mut self, amount: f32) {
        self.set_zoom(self.zoom + amount, Vec2::ZERO);
    }

    fn set_zoom(&mut self, next: f32, pointer: Vec2) {
        let next = next.clamp(1.0, 5.0);
        self.pan = if next == 1.0 {
            Vec2::ZERO
        } else {
            pointer + (self.pan - pointer) * (next / self.zoom)
        };
        self.zoom = next;
    }

    pub fn key(&self, ui: &Ui) -> Option<Action> {
        ui.input(|input| {
            if input.modifiers.alt || input.modifiers.ctrl || input.modifiers.command {
                return None;
            }
            if input.key_pressed(Key::Escape) {
                return Some(if self.guided && !self.pending {
                    Action::Guide
                } else {
                    Action::Library
                });
            }
            if input.key_pressed(Key::ArrowRight) {
                return Some(Action::Turn(if self.book.rtl { -1 } else { 1 }));
            }
            if input.key_pressed(Key::ArrowLeft) {
                return Some(Action::Turn(if self.book.rtl { 1 } else { -1 }));
            }
            if input.key_pressed(Key::Plus) || input.key_pressed(Key::Equals) {
                return Some(Action::Zoom(0.5));
            }
            if input.key_pressed(Key::Minus) {
                return Some(Action::Zoom(-0.5));
            }
            if input.key_pressed(Key::Num0) {
                return Some(Action::Fit);
            }
            None
        })
    }

    pub fn display(&mut self, ui: &mut Ui, icons: &TextureHandle) -> Option<Action> {
        self.animate(ui.ctx());
        let viewport = ui.max_rect();
        let width = viewport.width();
        let narrow = width <= 600.0;
        let top = Rect::from_min_size(viewport.min, vec2(width, 56.0));
        let bottom = Rect::from_min_max(
            pos2(
                viewport.left(),
                viewport.bottom() - if narrow { 104.0 } else { 70.0 },
            ),
            viewport.max,
        );
        let stage = Rect::from_min_max(top.left_bottom(), bottom.right_top());
        ui.painter().rect_filled(viewport, 0, STAGE);
        ui.painter().rect_filled(top, 0, CHROME);
        ui.painter().rect_filled(bottom, 0, CHROME);

        let mut action = None;
        self.header(ui, top, icons, &mut action);
        self.footer(ui, bottom, narrow, icons, &mut action);
        self.stage(ui, stage).or(action)
    }

    fn header(
        &mut self,
        ui: &mut Ui,
        rect: Rect,
        icons: &TextureHandle,
        action: &mut Option<Action>,
    ) {
        let inner = rect.shrink2(vec2(8.0, 6.0));
        let back_rect = Rect::from_min_size(inner.min, vec2(86.0, inner.height()));
        let fullscreen_rect =
            Rect::from_min_max(pos2(inner.right() - 44.0, inner.top()), inner.max);
        let direction_rect = Rect::from_min_max(
            pos2(fullscreen_rect.left() - 102.0, inner.top()),
            fullscreen_rect.left_bottom(),
        );
        let title_rect = Rect::from_min_max(
            pos2(back_rect.right() + 10.0, inner.top()),
            pos2(direction_rect.left() - 8.0, inner.bottom()),
        );
        let mut row = region(
            ui,
            "reader-heading",
            back_rect,
            Layout::left_to_right(Align::Center),
        );
        let back = egui::Button::image_and_text(
            icon(icons, Symbol::Back, 21.0, Color32::WHITE),
            bold("Library", 15.0, Color32::WHITE),
        )
        .frame(false)
        .min_size(vec2(86.0, 44.0));
        let back = row.add(back);
        if std::mem::take(&mut self.focus_library) {
            back.request_focus();
        }
        if back.clicked() {
            *action = Some(Action::Library);
        }
        let mut title = region(
            ui,
            "reader-title",
            title_rect,
            Layout::left_to_right(Align::Center),
        );
        title
            .add(
                egui::Label::new(bold(
                    &self.book.title,
                    14.0,
                    Color32::from_rgb(201, 196, 212),
                ))
                .truncate(),
            )
            .on_hover_text(&self.book.title);
        let mut direction = region(
            ui,
            "reader-direction",
            direction_rect,
            Layout::right_to_left(Align::Center),
        );
        let label = if self.book.rtl {
            "Right to left"
        } else {
            "Left to right"
        };
        if direction.add(flat(label, 13.0, LIGHT_TEXT)).clicked() {
            *action = Some(Action::Direction);
        }
        let mut fullscreen = region(
            ui,
            "reader-fullscreen",
            fullscreen_rect,
            Layout::right_to_left(Align::Center),
        );
        fullscreen_button(&mut fullscreen, icons, LIGHT_TEXT);
    }

    fn footer(
        &self,
        ui: &mut Ui,
        rect: Rect,
        narrow: bool,
        icons: &TextureHandle,
        action: &mut Option<Action>,
    ) {
        let width = (rect.width() - 16.0).min(720.0);
        let centers = rect.center();
        let nav_width = if narrow {
            (width * 0.34).max(96.0)
        } else {
            184.0
        };
        let nav =
            Rect::from_center_size(centers, vec2(nav_width, if narrow { 60.0 } else { 54.0 }));
        let gap = if narrow { 6.0 } else { 20.0 };
        let left = Rect::from_min_max(
            pos2(centers.x - width / 2.0, rect.top() + 8.0),
            pos2(nav.left() - gap, rect.bottom() - 8.0),
        );
        let right = Rect::from_min_max(
            pos2(nav.right() + gap, rect.top() + 8.0),
            pos2(centers.x + width / 2.0, rect.bottom() - 8.0),
        );
        let guide_width = if self.guided { 83.0 } else { 66.0 };
        let digits = (self.page + 1).ilog10() + self.book.pages.ilog10();
        let position_width = (84.0 + digits as f32 * 8.0).min(left.width());
        let guide_rect = if narrow {
            Rect::from_min_size(left.min, vec2(guide_width, 44.0))
        } else {
            Rect::from_min_size(
                pos2(
                    left.right() - position_width - 10.0 - guide_width,
                    centers.y - 22.0,
                ),
                vec2(guide_width, 44.0),
            )
        };
        let position_rect = if narrow {
            Rect::from_min_size(
                pos2(left.left() + 4.0, left.top() + 44.0),
                vec2(left.width() - 4.0, 44.0),
            )
        } else {
            Rect::from_min_size(
                pos2(left.right() - position_width, centers.y - 22.0),
                vec2(position_width, 44.0),
            )
        };
        let guide = |ui: &mut Ui, selected: &mut Option<Action>| {
            let label = if self.guided { "Full page" } else { "Guided" };
            if ui
                .add_enabled(
                    !self.pending,
                    egui::Button::new(bold(label, 13.0, LIGHT_TEXT))
                        .min_size(vec2(guide_width, 44.0))
                        .fill(CHROME)
                        .stroke(Stroke::new(1.0, CHROME_LINE))
                        .corner_radius(12),
                )
                .clicked()
            {
                *selected = Some(Action::Guide);
            }
        };
        let position = |ui: &mut Ui, selected: &mut Option<Action>| {
            ui.vertical(|ui| {
                ui.spacing_mut().item_spacing.y = 0.0;
                let label = format!("Page {} / {}", self.page + 1, self.book.pages);
                let height = if self.guided { 26.0 } else { 44.0 };
                let button = egui::Button::new((
                    bold(label, 13.0, Color32::WHITE),
                    icon(icons, Symbol::Down, 14.0, LIGHT_TEXT),
                ))
                .frame(false)
                .min_size(vec2(44.0, height));
                let picker = ui.add_enabled(!self.pending, button);
                picker.widget_info(|| {
                    egui::WidgetInfo::labeled(
                        egui::Role::Button,
                        !self.pending,
                        format!("Page {} / {}. Go to page", self.page + 1, self.book.pages),
                    )
                });
                if picker.clicked() {
                    *selected = Some(Action::Jump);
                }
                if self.guided {
                    let hint = if self.detecting {
                        "Finding panels…".to_owned()
                    } else if self.panels.is_empty() {
                        "No clear panels".to_owned()
                    } else {
                        format!("Panel {} / {}", self.panel + 1, self.panels.len())
                    };
                    ui.label(text(hint, 11.0, LIGHT_TEXT));
                }
            });
        };
        let mut guide_ui = region(
            ui,
            "guide-control",
            guide_rect,
            Layout::top_down(Align::Min),
        );
        guide(&mut guide_ui, action);
        let mut position_ui = region(
            ui,
            "page-position",
            position_rect,
            Layout::top_down(Align::Min),
        );
        position_ui.spacing_mut().button_padding.x = 3.0;
        position(&mut position_ui, action);

        ui.painter().rect_filled(nav, 14, TURN);
        ui.painter().line_segment(
            [
                pos2(nav.center().x, nav.top()),
                pos2(nav.center().x, nav.bottom()),
            ],
            Stroke::new(1.0, Color32::from_rgb(191, 178, 235)),
        );
        for (side, delta) in (if self.book.rtl { [1, -1] } else { [-1, 1] })
            .into_iter()
            .enumerate()
        {
            let area = Rect::from_min_size(
                pos2(nav.left() + side as f32 * nav_width / 2.0, nav.top()),
                vec2(nav_width / 2.0, nav.height()),
            );
            let mut button_ui = region(ui, ("turn", side), area, Layout::top_down(Align::Center));
            let enabled = !self.pending
                && !self.detecting
                && if delta < 0 {
                    self.page > 0 || self.panel > 0
                } else {
                    self.page + 1 < self.book.pages || self.panel + 1 < self.panels.len()
                };
            let color = if enabled {
                Color32::from_rgb(36, 27, 55)
            } else {
                Color32::from_rgb(119, 109, 141)
            };
            let symbol = if side == 0 {
                Symbol::Left
            } else {
                Symbol::Right
            };
            let arrow = icon(icons, symbol, if narrow { 24.0 } else { 21.0 }, color);
            let label = bold(if delta < 0 { "Prev" } else { "Next" }, 15.0, color);
            let button = if narrow {
                egui::Button::image(arrow)
            } else if side == 0 {
                egui::Button::image_and_text(arrow, label)
            } else {
                egui::Button::new((label, arrow))
            };
            let has_panel = self
                .panel
                .checked_add_signed(delta as isize)
                .is_some_and(|index| index < self.panels.len());
            let name = match (delta < 0, has_panel) {
                (true, true) => "Previous panel",
                (true, false) => "Previous page",
                (false, true) => "Next panel",
                (false, false) => "Next page",
            };
            let response = button_ui
                .add(button.frame(false).min_size(area.size()))
                .on_hover_text(name);
            response.widget_info(|| egui::WidgetInfo::labeled(egui::Role::Button, enabled, name));
            if enabled && response.clicked() {
                *action = Some(Action::Turn(delta));
            }
        }

        let zoom_size = if narrow {
            vec2(88.0, 88.0)
        } else {
            vec2(136.0, 44.0)
        };
        let zoom_origin = if narrow {
            pos2(right.right() - zoom_size.x, right.top())
        } else {
            pos2(right.left(), right.center().y - zoom_size.y / 2.0)
        };
        let zoom = Rect::from_min_size(zoom_origin, zoom_size);
        ui.painter().rect_stroke(
            zoom,
            12,
            Stroke::new(1.0, CHROME_LINE),
            egui::StrokeKind::Inside,
        );
        if narrow {
            ui.painter().hline(
                zoom.left()..=zoom.right(),
                zoom.top() + 44.0,
                Stroke::new(1.0, CHROME_LINE),
            );
        }
        let value = if self.zoom == 1.0 {
            "Fit".to_owned()
        } else {
            format!("{:.0}%", self.zoom * 100.0)
        };
        let controls = if narrow {
            [(0.0, 44.0, 44.0), (0.0, 0.0, 88.0), (44.0, 44.0, 44.0)]
        } else {
            [(0.0, 0.0, 44.0), (44.0, 0.0, 48.0), (92.0, 0.0, 44.0)]
        };
        for (index, (x, y, width)) in controls.into_iter().enumerate() {
            let area = Rect::from_min_size(zoom.min + vec2(x, y), vec2(width, 44.0));
            let mut button_ui = region(ui, ("zoom", index), area, Layout::top_down(Align::Center));
            let tooltip = ["Zoom out", "Fit to view", "Zoom in"][index];
            let button = if index == 1 {
                flat(&value, 13.0, LIGHT_TEXT)
            } else {
                egui::Button::image(icon(
                    icons,
                    if index == 0 {
                        Symbol::Minus
                    } else {
                        Symbol::Plus
                    },
                    21.0,
                    LIGHT_TEXT,
                ))
                .frame(false)
            };
            let enabled = !self.pending && !self.detecting;
            let response = button_ui
                .add_enabled(enabled, button.min_size(area.size()))
                .on_hover_text(tooltip);
            response
                .widget_info(|| egui::WidgetInfo::labeled(egui::Role::Button, enabled, tooltip));
            if response.clicked() {
                *action = Some([Action::Zoom(-0.5), Action::Fit, Action::Zoom(0.5)][index]);
            }
        }
    }

    fn stage(&mut self, ui: &mut Ui, area: Rect) -> Option<Action> {
        let response = ui.interact(
            area,
            ui.scope_id().with("comic-stage"),
            Sense::click_and_drag(),
        );
        if self.texture.is_none() {
            let painter = ui.painter_at(area);
            let label = self.error.as_deref().unwrap_or("Loading page…");
            painter.text(
                area.center(),
                egui::Align2::CENTER_CENTER,
                label,
                egui::FontId::proportional(15.0),
                LIGHT_TEXT,
            );
            return None;
        }

        let interactive = !self.pending && !self.detecting;
        let gesture = ui.input(|input| input.multi_touch());
        if let Some(gesture) = gesture
            && area.contains(gesture.start_pos)
        {
            self.multi_touch = true;
            self.swipe = Vec2::ZERO;
            if interactive {
                let center = gesture.center_pos - area.center();
                self.pan += gesture.translation_delta;
                self.set_zoom(self.zoom * gesture.zoom_delta, center);
            }
        } else if interactive && response.hovered() {
            let (zoom, scroll) = ui.input(|input| (input.zoom_delta(), input.smooth_scroll_delta));
            let pointer = response
                .hover_pos()
                .map_or(Vec2::ZERO, |position| position - area.center());
            if zoom != 1.0 {
                self.set_zoom(self.zoom * zoom, pointer);
            } else if self.zoom > 1.0 {
                self.pan += scroll;
            }
        }
        if interactive && self.zoom > 1.0 {
            if response.dragged() && gesture.is_none() {
                ui.ctx().set_cursor_icon(CursorIcon::Grabbing);
                self.pan += response.drag_delta();
            } else if response.hovered() {
                ui.ctx().set_cursor_icon(CursorIcon::Grab);
            }
        } else if interactive
            && !self.multi_touch
            && response.dragged()
            && ui.input(|input| input.any_touches())
        {
            self.swipe += response.drag_delta();
        }
        let mut turn = None;
        if response.drag_stopped() {
            if interactive
                && self.zoom == 1.0
                && !self.multi_touch
                && self.swipe.x.abs() > 60.0_f32.max(self.swipe.y.abs() * 1.25)
            {
                turn = Some(Action::Turn(if (self.swipe.x < 0.0) != self.book.rtl {
                    1
                } else {
                    -1
                }));
            }
            self.swipe = Vec2::ZERO;
        }
        if !ui.input(|input| input.any_touches()) {
            self.multi_touch = false;
        }

        let current = self.panels.get(self.panel).filter(|_| self.guided);
        let uv = current.map_or_else(
            || Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
            |panel| Rect::from_min_size(pos2(panel.x, panel.y), vec2(panel.w, panel.h)),
        );
        if let Some(texture) = &self.texture {
            let pixels = texture.resolution_vec2() * uv.size();
            let available = area.size()
                - if current.is_some() {
                    Vec2::splat(16.0)
                } else {
                    Vec2::ZERO
                };
            let fit = (available.x / pixels.x)
                .min(available.y / pixels.y)
                .max(0.001);
            let size = pixels * fit * self.zoom;
            let limit = ((size - area.size()) / 2.0).max(Vec2::ZERO);
            self.pan = self.pan.clamp(-limit, limit);
            ui.painter_at(area).image(
                texture.id(),
                Rect::from_center_size(area.center() + self.pan, size),
                uv,
                Color32::WHITE,
            );
        }
        turn
    }
}

pub fn region(
    ui: &mut Ui,
    id: impl std::hash::Hash + std::fmt::Debug,
    rect: Rect,
    layout: Layout,
) -> Ui {
    let mut child = ui.new_child(UiBuilder::new().id_salt(id).max_rect(rect).layout(layout));
    child.set_clip_rect(child.clip_rect().intersect(rect));
    child
}

fn flat(label: impl Into<String>, size: f32, color: Color32) -> egui::Button<'static> {
    egui::Button::new(bold(label, size, color))
        .min_size(vec2(44.0, 44.0))
        .frame(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_reader_controls_and_keyboard_emit_actions() {
        use egui::{Event, Modifiers, PointerButton, RawInput};

        let ctx = egui::Context::default();
        install(&ctx);
        let book = Book {
            id: "test".into(),
            title: "Folio sample".into(),
            format: "cbz".into(),
            pages: 3,
            page: 0,
            rtl: false,
            selected_at: 0,
            size: 0,
        };
        let icons = texture(&ctx, "test-icons", &image::RgbaImage::new(192, 24));
        let mut reader = Reader::new(book, false);
        let mut input = |events| {
            let mut action = None;
            let _ = ctx.run_ui(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(1100.0, 780.0))),
                    events,
                    ..Default::default()
                },
                |ui| {
                    action = reader.display(ui, &icons).or_else(|| reader.key(ui));
                },
            );
            action
        };

        input(Vec::new());
        for (center, expected) in [
            (pos2(596.0, 745.0), "turn"),
            (pos2(310.0, 745.0), "guide"),
            (pos2(391.0, 745.0), "jump"),
        ] {
            input(vec![Event::PointerMoved(center)]);
            let button = |pressed| Event::PointerButton {
                pos: center,
                button: PointerButton::Primary,
                pressed,
                modifiers: Modifiers::NONE,
            };
            input(vec![button(true)]);
            let picked = input(vec![button(false)]);
            assert!(
                matches!(
                    (expected, picked),
                    ("turn", Some(Action::Turn(1)))
                        | ("guide", Some(Action::Guide))
                        | ("jump", Some(Action::Jump))
                ),
                "Could not access {expected}"
            );
        }
        let key = input(vec![Event::Key {
            key: Key::ArrowRight,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers: Modifiers::NONE,
        }]);
        assert!(matches!(key, Some(Action::Turn(1))));
    }
}
