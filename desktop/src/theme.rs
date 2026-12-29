use eframe::egui::{
    self, Color32, FontData, FontDefinitions, FontFamily, FontId, Frame, Margin, Rect, RichText,
    Stroke, Ui, Vec2, pos2,
};

pub const PAPER: Color32 = Color32::from_rgb(250, 249, 246);
pub const INK: Color32 = Color32::from_rgb(32, 29, 57);
pub const MUTED: Color32 = Color32::from_rgb(96, 94, 112);
pub const PURPLE: Color32 = Color32::from_rgb(73, 55, 219);
pub const LINE: Color32 = Color32::from_rgb(222, 220, 228);
pub const STAGE: Color32 = Color32::from_rgb(16, 16, 21);
pub const CHROME: Color32 = Color32::from_rgb(29, 29, 37);
pub const LIGHT_TEXT: Color32 = Color32::from_rgb(214, 208, 226);
pub const CHROME_LINE: Color32 = Color32::from_rgb(72, 67, 82);
pub const TURN: Color32 = Color32::from_rgb(216, 206, 255);

#[derive(Clone, Copy)]
pub enum Symbol {
    Plus,
    Help,
    Back,
    Left,
    Right,
    Down,
    Minus,
    Trash,
    Fullscreen,
    ExitFullscreen,
}

pub fn icon(
    atlas: &egui::TextureHandle,
    symbol: Symbol,
    size: f32,
    color: Color32,
) -> egui::Image<'static> {
    let step = 1.0 / (Symbol::ExitFullscreen as usize + 1) as f32;
    let left = symbol as usize as f32 * step;
    let uv = Rect::from_min_max(pos2(left, 0.0), pos2(left + step, 1.0));
    egui::Image::new((atlas.id(), Vec2::splat(size)))
        .uv(uv)
        .tint(color)
        .fit_to_exact_size(Vec2::splat(size))
}

pub fn fullscreen_button(ui: &mut Ui, atlas: &egui::TextureHandle, color: Color32) {
    let fullscreen = ui.input(|input| input.viewport().fullscreen == Some(true));
    let (symbol, label) = if fullscreen {
        (Symbol::ExitFullscreen, "Exit fullscreen")
    } else {
        (Symbol::Fullscreen, "Enter fullscreen")
    };
    let response = ui
        .add(
            egui::Button::image(icon(atlas, symbol, 21.0, color))
                .min_size(Vec2::splat(44.0))
                .frame(false),
        )
        .on_hover_text(format!("{label} (F11)"));
    response.widget_info(|| egui::WidgetInfo::labeled(egui::Role::Button, true, label));
    if response.clicked() {
        ui.ctx()
            .send_viewport_cmd(egui::ViewportCommand::Fullscreen(!fullscreen));
    }
}

pub fn fullscreen_shortcut(ctx: &egui::Context, allow_escape: bool) -> bool {
    use egui::{Event, Key, Modifiers, ViewportCommand};

    let command = ctx.input(|input| {
        let fullscreen = input.viewport().fullscreen == Some(true);
        input.events.iter().find_map(|event| match event {
            Event::Key {
                key: Key::F11,
                pressed: true,
                repeat: false,
                modifiers: Modifiers::NONE,
                ..
            } => Some(!fullscreen),
            Event::Key {
                key: Key::Escape,
                pressed: true,
                repeat: false,
                modifiers: Modifiers::NONE,
                ..
            } if fullscreen && allow_escape => Some(false),
            _ => None,
        })
    });
    if let Some(fullscreen) = command {
        ctx.send_viewport_cmd(ViewportCommand::Fullscreen(fullscreen));
    }
    command.is_some()
}

fn bold_family() -> FontFamily {
    FontFamily::Name("folio-bold".into())
}

pub fn install(ctx: &egui::Context) {
    let mut fonts = FontDefinitions::default();
    fonts.font_data.insert(
        "manrope".into(),
        FontData::from_static(include_bytes!("../assets/manrope-medium.ttf")).into(),
    );
    fonts.font_data.insert(
        "manrope-bold".into(),
        FontData::from_static(include_bytes!("../assets/manrope-bold.ttf")).into(),
    );
    let proportional = fonts.families.entry(FontFamily::Proportional).or_default();
    proportional.insert(0, "manrope".into());
    let mut bold = proportional.clone();
    bold[0] = "manrope-bold".into();
    fonts.families.insert(bold_family(), bold);
    ctx.set_fonts(fonts);
    ctx.set_theme(egui::Theme::Light);
    ctx.global_style_mut(|style| {
        style.animation_time = 0.0;
        style.spacing.item_spacing = Vec2::new(8.0, 8.0);
        style.spacing.button_padding = Vec2::new(9.0, 3.0);
        style.visuals.panel_fill = PAPER;
        style.visuals.window_fill = Color32::WHITE;
        style.visuals.override_text_color = Some(INK);
        style.visuals.selection.bg_fill = PURPLE;
        style.visuals.selection.stroke = Stroke::new(1.0, Color32::WHITE);
        style
            .text_styles
            .insert(egui::TextStyle::Body, FontId::proportional(16.0));
        style
            .text_styles
            .insert(egui::TextStyle::Button, FontId::new(15.0, bold_family()));
    });
}

pub fn text(label: impl Into<String>, size: f32, color: Color32) -> RichText {
    RichText::new(label)
        .font(FontId::proportional(size))
        .color(color)
}

pub fn bold(label: impl Into<String>, size: f32, color: Color32) -> RichText {
    RichText::new(label)
        .font(FontId::new(size, bold_family()))
        .color(color)
}

pub fn heading(label: impl Into<String>, size: f32) -> RichText {
    bold(label, size, INK).extra_letter_spacing(-0.055 * size)
}

pub fn action(label: impl Into<String>, fill: Color32, color: Color32) -> egui::Button<'static> {
    egui::Button::new(bold(label, 15.0, color))
        .min_size(egui::vec2(44.0, 44.0))
        .fill(fill)
        .stroke(Stroke::NONE)
        .corner_radius(12)
}

pub fn dialog(id: impl Into<egui::Id>) -> egui::Modal {
    egui::Modal::new(id.into())
        .frame(
            Frame::new()
                .fill(Color32::WHITE)
                .corner_radius(20)
                .inner_margin(Margin::same(28)),
        )
        .backdrop_color(Color32::from_rgba_unmultiplied(21, 18, 38, 153))
}

pub fn texture(ctx: &egui::Context, name: &str, image: &image::RgbaImage) -> egui::TextureHandle {
    let size = [image.width() as usize, image.height() as usize];
    ctx.load_texture(
        name,
        egui::ColorImage::from_rgba_unmultiplied(size, image.as_raw()),
        egui::TextureOptions::LINEAR,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui::{Event, Key, Modifiers, RawInput, ViewportCommand, ViewportId};

    #[test]
    fn f11_toggles_fullscreen_and_escape_respects_dialogs() {
        let check = |fullscreen, allow_escape, key, expected: Option<bool>| {
            let ctx = egui::Context::default();
            let mut input = RawInput::default();
            input
                .viewports
                .get_mut(&ViewportId::ROOT)
                .unwrap()
                .fullscreen = Some(fullscreen);
            input.events.push(Event::Key {
                key,
                physical_key: None,
                pressed: true,
                repeat: false,
                modifiers: Modifiers::NONE,
            });
            let output = ctx.run_ui(input, |_| {
                assert_eq!(fullscreen_shortcut(&ctx, allow_escape), expected.is_some());
            });
            let command = output.viewport_output[&ViewportId::ROOT]
                .commands
                .iter()
                .find_map(|command| match command {
                    ViewportCommand::Fullscreen(enabled) => Some(*enabled),
                    _ => None,
                });
            assert_eq!(command, expected);
        };
        check(false, true, Key::F11, Some(true));
        check(true, true, Key::F11, Some(false));
        check(true, true, Key::Escape, Some(false));
        check(true, false, Key::Escape, None);
        check(false, true, Key::Escape, None);
    }
}
