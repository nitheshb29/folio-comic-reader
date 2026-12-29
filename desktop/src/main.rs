#![cfg_attr(
    all(windows, not(debug_assertions), not(test)),
    windows_subsystem = "windows"
)]

mod app;
mod camera;
mod formats;
mod guided;
mod library;
mod pairing;
mod reader;
mod theme;
mod worker;

use eframe::egui;

fn main() -> eframe::Result {
    let paths = std::env::args_os()
        .skip(1)
        .map(std::path::PathBuf::from)
        .collect();
    let icon = eframe::icon_data::from_png_bytes(include_bytes!("../../public/192.png"))
        .expect("Folio icon is a PNG");
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1100.0, 780.0])
            .with_min_inner_size([360.0, 480.0])
            .with_icon(icon),
        renderer: eframe::Renderer::Glow,
        ..Default::default()
    };
    let result = eframe::run_native(
        "Folio · Comic reader",
        options,
        Box::new(move |cc| Ok(Box::new(app::Folio::new(&cc.egui_ctx, paths)?))),
    );
    if let Err(error) = &result {
        rfd::MessageDialog::new()
            .set_title("Folio could not start")
            .set_description(error.to_string())
            .set_level(rfd::MessageLevel::Error)
            .show();
    }
    result
}
