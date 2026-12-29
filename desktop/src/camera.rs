use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
    mpsc::{self, Receiver, Sender, SyncSender, TrySendError},
};
use std::{thread, time::Duration};

use anyhow::{Context, Result};
use image::{DynamicImage, GrayImage, ImageFormat, RgbaImage};
use nokhwa::pixel_format::RgbFormat;
use nokhwa::utils::{ApiBackend, CameraIndex, FrameFormat, RequestedFormat, RequestedFormatType};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};

pub enum Event {
    Frame(RgbaImage),
    Code(String),
    Error(String),
}

pub struct Camera {
    stop: Arc<AtomicBool>,
    frames: Receiver<RgbaImage>,
    result: Receiver<Event>,
}

impl Camera {
    pub fn start() -> Result<Self> {
        let stop = Arc::new(AtomicBool::new(false));
        let worker_stop = Arc::clone(&stop);
        let (frame_sender, frames) = mpsc::sync_channel(1);
        let (result_sender, result) = mpsc::channel();
        thread::Builder::new()
            .name("folio-camera".into())
            .spawn(move || {
                if let Err(error) = scan(worker_stop, frame_sender, &result_sender) {
                    let _ = result_sender.send(Event::Error(format!("{error:#}")));
                }
            })
            .context("Start the camera worker")?;
        Ok(Self {
            stop,
            frames,
            result,
        })
    }

    pub fn try_recv(&self) -> Option<Event> {
        self.result
            .try_recv()
            .ok()
            .or_else(|| self.frames.try_recv().ok().map(Event::Frame))
    }
}

impl Drop for Camera {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

struct Apartment;

impl Apartment {
    fn initialize() -> Result<Self> {
        // Camera capture uses an STA. Each worker balances its COM setup on exit.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.ok()?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn scan(
    stop: Arc<AtomicBool>,
    frames: SyncSender<RgbaImage>,
    result: &Sender<Event>,
) -> Result<()> {
    // The Media Foundation backend initializes globally. A new scan may start
    // while a canceled scan is finishing its last frame.
    static CAPTURE: Mutex<()> = Mutex::new(());
    let _capture = CAPTURE.lock().unwrap_or_else(|error| error.into_inner());
    if stop.load(Ordering::Relaxed) {
        return Ok(());
    }

    let _apartment = Apartment::initialize().context("Initialize Windows camera APIs")?;
    let format = RequestedFormat::new::<RgbFormat>(RequestedFormatType::None);
    let mut camera =
        nokhwa::Camera::with_backend(CameraIndex::Index(0), format, ApiBackend::MediaFoundation)
            .context("Camera unavailable. Paste the pairing code instead")?;
    camera.open_stream().context("Open the Windows camera")?;
    while !stop.load(Ordering::Relaxed) {
        let frame = camera.frame().context("Read from the Windows camera")?;
        let image = if frame.source_frame_format() == FrameFormat::MJPEG {
            image::load_from_memory_with_format(frame.buffer(), ImageFormat::Jpeg)?
        } else {
            DynamicImage::ImageRgb8(frame.decode_image::<RgbFormat>()?)
        };
        let preview = image.resize(640, 640, image::imageops::FilterType::Triangle);
        if let Some(code) = read_code(&preview.to_luma8()) {
            drop(camera);
            let _ = result.send(Event::Code(code));
            return Ok(());
        }
        if let Err(TrySendError::Disconnected(_)) = frames.try_send(preview.into_rgba8()) {
            break;
        }
        thread::sleep(Duration::from_millis(90));
    }
    Ok(())
}

fn read_code(pixels: &GrayImage) -> Option<String> {
    let mut prepared = rqrr::PreparedImage::prepare_from_greyscale(
        pixels.width() as usize,
        pixels.height() as usize,
        |x, y| pixels.get_pixel(x as u32, y as u32)[0],
    );
    prepared.detect_grids().into_iter().find_map(|grid| {
        let (_, code) = grid.decode().ok()?;
        (code.len() == 48
            && code
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
        .then_some(code)
    })
}

#[cfg(test)]
mod tests {
    use image::Luma;
    use qrcode::{Color, QrCode};

    use super::*;

    fn qr_image(text: &str) -> GrayImage {
        let qr = QrCode::new(text).unwrap();
        let size = (qr.width() as u32 + 8) * 8;
        let mut image = GrayImage::from_pixel(size, size, Luma([255]));
        for y in 0..qr.width() {
            for x in 0..qr.width() {
                if qr[(x, y)] == Color::Dark {
                    for dy in 0..8 {
                        for dx in 0..8 {
                            image.put_pixel(
                                (x as u32 + 4) * 8 + dx,
                                (y as u32 + 4) * 8 + dy,
                                Luma([0]),
                            );
                        }
                    }
                }
            }
        }
        image
    }

    #[test]
    fn reads_folio_pairing_codes_without_accepting_unrelated_qrs() {
        let code = "0123456789abcdef0123456789abcdef0123456789abcdef";
        assert_eq!(read_code(&qr_image(code)).as_deref(), Some(code));
        assert!(read_code(&qr_image("https://example.com")).is_none());
    }
}
