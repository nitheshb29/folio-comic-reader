use std::cmp::Ordering;
use std::fs::File;
use std::io::{BufReader, Cursor, Read, Seek};
use std::path::Path;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use image::codecs::{gif::GifDecoder, png::PngDecoder, webp::WebPDecoder};
use image::metadata::{LoopCount, Orientation};
use image::{
    AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, RgbaImage,
};
use rars::{Archive, ArchiveReadOptions, ArchiveReader};
use zip::ZipArchive;

#[cfg(windows)]
#[path = "formats_windows.rs"]
mod windows_codec;

const MIB: u64 = 1024 * 1024;
const MAX_ARCHIVE_ENTRIES: usize = 10_000;
const MAX_PAGES: usize = 5_000;
const MAX_PAGE_BYTES: u64 = 50 * MIB;
const MAX_SOURCE_SIDE: u32 = 32_768;
const MAX_SOURCE_PIXELS: u64 = 40_000_000;
const MAX_RENDER_SIDE: u32 = 4_096;
const MAX_RENDER_PIXELS: f64 = 12_000_000.0;
const MAX_ANIMATION_BYTES: usize = (96 * MIB) as usize;
const MAX_ANIMATION_FRAMES: usize = 160;
const MAX_ANIMATION_DURATION: Duration = Duration::from_secs(60);
const MAX_ANIMATION_DECODE_TIME: Duration = Duration::from_secs(2);

pub struct Comic {
    source: Source,
}

pub struct RenderedPage {
    pub image: RgbaImage,
    pub animation: Option<Vec<Frame>>,
    pub repeat: Option<u32>,
}

impl RenderedPage {
    fn still(image: RgbaImage) -> Self {
        Self {
            image,
            animation: None,
            repeat: None,
        }
    }
}

pub struct Frame {
    pub image: RgbaImage,
    pub delay: Duration,
}

enum Source {
    Zip(ZipArchive<BufReader<File>>, Vec<ArchivePage>),
    Rar(Box<Archive>, Vec<ArchivePage>),
    #[cfg(windows)]
    Pdf(windows_codec::Pdf),
}

struct ArchivePage {
    index: usize,
    name: String,
    size: u64,
}

pub fn identify(head: &[u8]) -> Result<&'static str> {
    let head = &head[..head.len().min(1024)];
    if head.windows(5).any(|signature| signature == b"%PDF-") {
        Ok("pdf")
    } else if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
        Ok("cbz")
    } else if head.starts_with(b"PK\x07\x08") {
        bail!("Split or multipart CBZ archives are unsupported.");
    } else if head.starts_with(b"Rar!\x1a\x07\x00") || head.starts_with(b"Rar!\x1a\x07\x01\x00") {
        Ok("cbr")
    } else if head.is_empty() {
        bail!("The selected file is empty.");
    } else {
        bail!("The selected file has no valid CBZ, CBR, or PDF signature.");
    }
}

impl Comic {
    pub fn open(path: &Path) -> Result<Self> {
        let file = File::open(path).with_context(|| format!("Open {}", path.display()))?;
        let bytes = file.metadata()?.len();
        ensure!(bytes > 0, "The selected file is empty.");
        let mut file = BufReader::new(file);
        let mut head = Vec::new();
        file.by_ref().take(1024).read_to_end(&mut head)?;

        let source = match identify(&head)? {
            "pdf" => {
                ensure!(bytes <= 1024 * MIB, "PDF files are limited to 1 GiB.");
                #[cfg(windows)]
                {
                    Source::Pdf(windows_codec::Pdf::open(path)?)
                }
                #[cfg(not(windows))]
                bail!("PDF rendering is available on Windows.");
            }
            "cbz" => {
                ensure!(bytes <= 2048 * MIB, "CBZ files are limited to 2 GiB.");
                file.rewind()?;
                open_zip(file)?
            }
            "cbr" => {
                ensure!(bytes <= 256 * MIB, "CBR files are limited to 256 MiB.");
                file.rewind()?;
                open_rar(file)?
            }
            _ => unreachable!("identify returns one of the three supported comic formats"),
        };

        let comic = Self { source };
        ensure!(comic.page_count() > 0, "This comic has no readable pages.");
        ensure!(
            comic.page_count() <= MAX_PAGES,
            "Comic exceeds the {MAX_PAGES}-page limit."
        );
        Ok(comic)
    }

    pub fn page_count(&self) -> usize {
        match &self.source {
            Source::Zip(_, pages) | Source::Rar(_, pages) => pages.len(),
            #[cfg(windows)]
            Source::Pdf(pdf) => pdf.count,
        }
    }

    pub fn format(&self) -> &'static str {
        match &self.source {
            Source::Zip(..) => "cbz",
            Source::Rar(..) => "cbr",
            #[cfg(windows)]
            Source::Pdf(..) => "pdf",
        }
    }

    pub fn render(&mut self, index: usize, max_width: u32) -> Result<RgbaImage> {
        Ok(self.render_inner(index, max_width, false)?.image)
    }

    pub fn render_page(&mut self, index: usize, max_width: u32) -> Result<RenderedPage> {
        self.render_inner(index, max_width, true)
    }

    fn render_inner(
        &mut self,
        index: usize,
        max_width: u32,
        animated: bool,
    ) -> Result<RenderedPage> {
        ensure!(index < self.page_count(), "Page index is out of range.");
        ensure!(max_width > 0, "Page width must be positive.");

        match &mut self.source {
            Source::Zip(zip, pages) => {
                let page = &pages[index];
                check_page_size(page)?;
                let file = zip.by_index(page.index).context("Open ZIP page")?;
                let mut bytes = Vec::new();
                file.take(MAX_PAGE_BYTES + 1).read_to_end(&mut bytes)?;
                decode_archive_page(&bytes, &page.name, max_width, animated)
            }
            Source::Rar(rar, pages) => {
                let page = &pages[index];
                check_page_size(page)?;
                let bytes = rar
                    .read_member_at_with_options(page.index, rar_options())
                    .with_context(|| format!("Read CBR page {}", page.name))?
                    .context("CBR page payload is missing")?;
                decode_archive_page(&bytes, &page.name, max_width, animated)
            }
            #[cfg(windows)]
            Source::Pdf(pdf) => pdf.render(index, max_width).map(RenderedPage::still),
        }
    }
}

fn open_zip(file: BufReader<File>) -> Result<Source> {
    let mut zip = ZipArchive::new(file).context("Read CBZ archive")?;
    ensure!(
        zip.len() <= MAX_ARCHIVE_ENTRIES,
        "CBZ archive exceeds the {MAX_ARCHIVE_ENTRIES}-entry limit."
    );
    let mut pages = Vec::new();
    for index in 0..zip.len() {
        let entry = zip.by_index_raw(index).context("Read CBZ entry")?;
        let name = entry.name()?;
        if !entry.is_file() || entry.size() == 0 || !is_page_path(&name) {
            continue;
        }
        ensure!(
            !entry.encrypted(),
            "Password-protected CBZ archives are unsupported."
        );
        pages.push(ArchivePage {
            index,
            name: name.into_owned(),
            size: entry.size(),
        });
    }
    pages.sort_by(|a, b| compare_paths(&a.name, &b.name));
    Ok(Source::Zip(zip, pages))
}

fn open_rar(file: BufReader<File>) -> Result<Source> {
    let rar =
        ArchiveReader::read_reader_with_options(file, rar_options()).context("Read CBR archive")?;
    ensure!(
        !rar.is_volume() && rar.has_next_volume() != Some(true),
        "Split or multipart CBR archives are unsupported."
    );
    ensure!(
        !rar.has_encrypted_headers(),
        "Password-protected CBR archives are unsupported."
    );
    ensure!(rar.truncation().is_none(), "The CBR archive is incomplete.");

    let mut pages = Vec::new();
    for (index, member) in rar.members().enumerate() {
        ensure!(
            index < MAX_ARCHIVE_ENTRIES,
            "CBR archive exceeds the {MAX_ARCHIVE_ENTRIES}-entry limit."
        );
        let meta = &member.meta;
        ensure!(
            !meta.is_split_before && !meta.is_split_after,
            "Split or multipart CBR archives are unsupported."
        );
        ensure!(
            !meta.is_encrypted,
            "Password-protected CBR archives are unsupported."
        );
        if meta.is_directory || meta.is_redirection || meta.unpacked_size == 0 {
            continue;
        }
        let name = meta.name_lossy();
        if is_page_path(&name) {
            pages.push(ArchivePage {
                index,
                name,
                size: meta.unpacked_size,
            });
        }
    }
    pages.sort_by(|a, b| compare_paths(&a.name, &b.name));
    Ok(Source::Rar(Box::new(rar), pages))
}

fn rar_options() -> ArchiveReadOptions<'static> {
    ArchiveReadOptions::new()
        .with_max_header_count((MAX_ARCHIVE_ENTRIES + 32) as u64)
        .with_max_header_bytes(16 * MIB)
        .with_max_member_output_bytes(MAX_PAGE_BYTES)
        .with_max_rar50_dictionary_bytes(128 * MIB)
        .with_solid_skip_budget(1024 * MIB)
}

fn check_page_size(page: &ArchivePage) -> Result<()> {
    ensure!(
        page.size <= MAX_PAGE_BYTES,
        "Page {} exceeds 50 MiB.",
        page.name
    );
    Ok(())
}

fn decode_archive_page(
    bytes: &[u8],
    name: &str,
    max_width: u32,
    animated: bool,
) -> Result<RenderedPage> {
    if animated
        && !bytes.is_empty()
        && bytes.len() as u64 <= MAX_PAGE_BYTES
        && let Ok(Some(page)) = try_animation(bytes, max_width)
    {
        return Ok(page);
    }
    decode_image(bytes, name, max_width).map(RenderedPage::still)
}

fn try_animation(bytes: &[u8], max_width: u32) -> Result<Option<RenderedPage>> {
    let cursor = Cursor::new(bytes);
    let page = match image::guess_format(bytes) {
        Ok(ImageFormat::Gif) => {
            let mut decoder = GifDecoder::new(cursor)?;
            decoder.set_limits(image_limits())?;
            let (width, height) = decoder.dimensions();
            check_image_dimensions(width, height)?;
            let repeat = gif_plays(bytes, decoder.loop_count());
            collect_animation(decoder, max_width, Orientation::NoTransforms, repeat)?
        }
        Ok(ImageFormat::WebP) => {
            let mut decoder = WebPDecoder::new(cursor)?;
            if !decoder.has_animation() {
                return Ok(None);
            }
            decoder.set_limits(image_limits())?;
            let (width, height) = decoder.dimensions();
            check_image_dimensions(width, height)?;
            let repeat = loop_plays(decoder.loop_count());
            let orientation = decoder.orientation()?;
            collect_animation(decoder, max_width, orientation, repeat)?
        }
        Ok(ImageFormat::Png) => {
            let mut decoder = PngDecoder::with_limits(cursor, image_limits())?;
            if !decoder.is_apng()? {
                return Ok(None);
            }
            let (width, height) = decoder.dimensions();
            check_image_dimensions(width, height)?;
            let orientation = decoder.orientation()?;
            let decoder = decoder.apng()?;
            let repeat = loop_plays(decoder.loop_count());
            collect_animation(decoder, max_width, orientation, repeat)?
        }
        _ => return Ok(None),
    };
    Ok(Some(page))
}

fn collect_animation<'a>(
    decoder: impl AnimationDecoder<'a>,
    max_width: u32,
    orientation: Orientation,
    repeat: Option<u32>,
) -> Result<RenderedPage> {
    let start = Instant::now();
    let mut frames = decoder.into_frames();
    let first = animation_frame(
        frames.next().context("Animation had no frames")??,
        max_width,
        orientation,
    );
    let frame_budget = (MAX_ANIMATION_BYTES / first.image.as_raw().len())
        .saturating_sub(1)
        .min(MAX_ANIMATION_FRAMES);
    if frame_budget < 2
        || first.delay > MAX_ANIMATION_DURATION
        || start.elapsed() > MAX_ANIMATION_DECODE_TIME
    {
        return Ok(RenderedPage::still(first.image));
    }
    let mut elapsed = first.delay;
    let mut tail = Vec::new();
    while let Some(next) = frames.next() {
        if tail.len() + 1 == frame_budget || start.elapsed() > MAX_ANIMATION_DECODE_TIME {
            return Ok(RenderedPage::still(first.image));
        }
        let Ok(frame) = next else {
            return Ok(RenderedPage::still(first.image));
        };
        let frame = animation_frame(frame, max_width, orientation);
        elapsed += frame.delay;
        if elapsed > MAX_ANIMATION_DURATION || start.elapsed() > MAX_ANIMATION_DECODE_TIME {
            return Ok(RenderedPage::still(first.image));
        }
        tail.push(frame);
    }
    if tail.is_empty() {
        return Ok(RenderedPage::still(first.image));
    }
    let image = first.image.clone();
    let animation = Some(std::iter::once(first).chain(tail).collect());
    Ok(RenderedPage {
        image,
        animation,
        repeat,
    })
}

fn animation_frame(frame: image::Frame, max_width: u32, orientation: Orientation) -> Frame {
    let (numerator, denominator) = frame.delay().numer_denom_ms();
    let delay = if f64::from(numerator) <= f64::from(denominator) * 10.0 {
        Duration::from_millis(100)
    } else {
        Duration::from_secs_f64(f64::from(numerator) / (1000.0 * f64::from(denominator)))
    };
    let mut image = DynamicImage::ImageRgba8(frame.into_buffer());
    image.apply_orientation(orientation);
    Frame {
        image: resize_page(image, max_width),
        delay,
    }
}

fn loop_plays(repeat: LoopCount) -> Option<u32> {
    match repeat {
        LoopCount::Infinite => None,
        LoopCount::Finite(count) => Some(count.get()),
    }
}

fn gif_plays(bytes: &[u8], repeat: LoopCount) -> Option<u32> {
    if let LoopCount::Finite(repeats) = repeat {
        return Some(repeats.get().saturating_add(1));
    }
    // The GIF codec reports both a missing loop extension and a declared infinite
    // loop as Infinite. Browsers play the animation once when no extension exists.
    if bytes.windows(16).any(|block| {
        block.starts_with(b"\x21\xff\x0bNETSCAPE2.0\x03\x01")
            || block.starts_with(b"\x21\xff\x0bANIMEXTS1.0\x03\x01")
    }) {
        None
    } else {
        Some(1)
    }
}

fn image_limits() -> Limits {
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SOURCE_SIDE);
    limits.max_image_height = Some(MAX_SOURCE_SIDE);
    limits.max_alloc = Some(256 * MIB);
    limits
}

fn decode_image(bytes: &[u8], name: &str, max_width: u32) -> Result<RgbaImage> {
    ensure!(
        !bytes.is_empty() && bytes.len() as u64 <= MAX_PAGE_BYTES,
        "Page {name} has an invalid encoded size."
    );
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    if reader.format().is_none()
        && let Ok(format) = ImageFormat::from_path(name)
    {
        reader.set_format(format);
    }
    let image = if reader.format() == Some(ImageFormat::Avif) {
        DynamicImage::ImageRgba8(
            decode_avif(bytes).with_context(|| format!("Read AVIF page {name}"))?,
        )
    } else {
        reader.limits(image_limits());
        let mut decoder = reader
            .into_decoder()
            .with_context(|| format!("Read image page {name}"))?;
        let (width, height) = decoder.dimensions();
        check_image_dimensions(width, height)?;
        let orientation = decoder.orientation().context("Read image orientation")?;
        let mut image = DynamicImage::from_decoder(decoder)
            .with_context(|| format!("Decode image page {name}"))?;
        image.apply_orientation(orientation);
        image
    };
    Ok(resize_page(image, max_width))
}

fn resize_page(mut image: DynamicImage, max_width: u32) -> RgbaImage {
    let (width, height) = fitted_size(
        f64::from(image.width()),
        f64::from(image.height()),
        max_width,
        false,
    );
    if (width, height) != (image.width(), image.height()) {
        image = image.resize_exact(width, height, image::imageops::FilterType::Triangle);
    }
    image.into_rgba8()
}

fn decode_avif(bytes: &[u8]) -> Result<RgbaImage> {
    use imgalifier_avif::{Av1Backend, Decoder, Limits};
    let limits = Limits {
        max_item_bytes: MAX_PAGE_BYTES as usize,
        max_pixels: MAX_SOURCE_PIXELS,
        max_threads: 1,
        ..Limits::default()
    };
    let backend = Av1Backend {
        threads: 1,
        max_pixels: MAX_SOURCE_PIXELS as u32,
    };
    let decoder = Decoder::new(bytes, backend, limits)?;
    let info = decoder.info()?;
    check_image_dimensions(info.width, info.height)?;
    let image = decoder.decode_primary()?;
    RgbaImage::from_raw(image.width, image.height, image.data)
        .context("Invalid AVIF raster dimensions")
}

fn check_image_dimensions(width: u32, height: u32) -> Result<()> {
    ensure!(
        width > 0
            && height > 0
            && width <= MAX_SOURCE_SIDE
            && height <= MAX_SOURCE_SIDE
            && u64::from(width) * u64::from(height) <= MAX_SOURCE_PIXELS,
        "Page image dimensions are too large or invalid."
    );
    Ok(())
}

fn fitted_size(width: f64, height: f64, max_width: u32, allow_enlarge: bool) -> (u32, u32) {
    let scaled_width = f64::from(max_width.min(MAX_RENDER_SIDE));
    let mut scale = (scaled_width / width)
        .min(f64::from(MAX_RENDER_SIDE) / height)
        .min((MAX_RENDER_PIXELS / (width * height)).sqrt());
    if !allow_enlarge {
        scale = scale.min(1.0);
    }
    (
        (width * scale).floor().max(1.0) as u32,
        (height * scale).floor().max(1.0) as u32,
    )
}

fn normalized_path(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    normalized
        .strip_prefix("./")
        .unwrap_or(&normalized)
        .trim_start_matches('/')
        .to_owned()
}

fn is_page_path(path: &str) -> bool {
    let path = normalized_path(path);
    if path.split('/').any(|segment| segment == "__MACOSX") {
        return false;
    }
    let base = path.rsplit('/').next().unwrap_or_default();
    let Some((_, ext)) = base.rsplit_once('.') else {
        return false;
    };
    !base.starts_with('.')
        && matches!(
            ext.to_ascii_lowercase().as_str(),
            "jpg" | "jpeg" | "png" | "webp" | "gif" | "avif" | "bmp"
        )
}

// Keep the desktop's zero-based page indices compatible with the web reader.
fn compare_paths(a: &str, b: &str) -> Ordering {
    let (normalized_a, normalized_b) = (normalized_path(a), normalized_path(b));
    let (mut segments_a, mut segments_b) = (normalized_a.split('/'), normalized_b.split('/'));
    loop {
        match (segments_a.next(), segments_b.next()) {
            (Some(a), Some(b)) => {
                let result = compare_segments(a, b);
                if result != Ordering::Equal {
                    return result;
                }
            }
            (Some(_), None) => return Ordering::Greater,
            (None, Some(_)) => return Ordering::Less,
            (None, None) => return a.encode_utf16().cmp(b.encode_utf16()),
        }
    }
}

fn compare_segments(a: &str, b: &str) -> Ordering {
    let a_folded: Vec<_> = a.to_lowercase().encode_utf16().collect();
    let b_folded: Vec<_> = b.to_lowercase().encode_utf16().collect();
    let (mut left, mut right) = (a_folded.as_slice(), b_folded.as_slice());
    while let (Some(&a), Some(&b)) = (left.first(), right.first()) {
        if is_digit(a) && is_digit(b) {
            let end_left = left.iter().take_while(|&&value| is_digit(value)).count();
            let end_right = right.iter().take_while(|&&value| is_digit(value)).count();
            let significant_left = significant_digits(&left[..end_left]);
            let significant_right = significant_digits(&right[..end_right]);
            let order = significant_left
                .len()
                .cmp(&significant_right.len())
                .then_with(|| significant_left.cmp(significant_right))
                .then_with(|| end_left.cmp(&end_right));
            if order != Ordering::Equal {
                return order;
            }
            left = &left[end_left..];
            right = &right[end_right..];
        } else {
            let order = a.cmp(&b);
            if order != Ordering::Equal {
                return order;
            }
            left = &left[1..];
            right = &right[1..];
        }
    }
    a_folded
        .len()
        .cmp(&b_folded.len())
        .then_with(|| a.encode_utf16().cmp(b.encode_utf16()))
}

fn is_digit(value: u16) -> bool {
    (u16::from(b'0')..=u16::from(b'9')).contains(&value)
}

fn significant_digits(run: &[u16]) -> &[u16] {
    let offset = run[..run.len() - 1]
        .iter()
        .take_while(|&&value| value == u16::from(b'0'))
        .count();
    &run[offset..]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archive_order_matches_web_reader() {
        let mut pages = [
            "ch2/10.jpg",
            "ch10/a.JPG",
            "ch2/01.jpg",
            "ch2\\2.jpg",
            "ch2/1.jpg",
        ];
        pages.sort_by(|a, b| compare_paths(a, b));
        assert_eq!(
            pages,
            [
                "ch2/1.jpg",
                "ch2/01.jpg",
                "ch2\\2.jpg",
                "ch2/10.jpg",
                "ch10/a.JPG"
            ]
        );
        assert!(is_page_path("ch2/1.JPG"));
        assert!(!is_page_path("__MACOSX/1.jpg"));
        assert!(!is_page_path("ch2/.hidden.jpg"));
    }

    #[test]
    fn rendered_page_has_bounded_dimensions() {
        assert_eq!(fitted_size(300.0, 600.0, 1000, false), (300, 600));
        assert_eq!(fitted_size(300.0, 600.0, 1000, true), (1000, 2000));
        let (width, height) = fitted_size(100_000.0, 100_000.0, 100_000, true);
        assert!(width <= MAX_RENDER_SIDE && height <= MAX_RENDER_SIDE);
        assert!(f64::from(width) * f64::from(height) <= MAX_RENDER_PIXELS);
    }

    fn animated_gif(count: usize, repeat: Option<image::codecs::gif::Repeat>) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = image::codecs::gif::GifEncoder::new(&mut bytes);
        if let Some(repeat) = repeat {
            encoder.set_repeat(repeat).unwrap();
        }
        for index in 0..count {
            let color = if index % 2 == 0 {
                [255, 0, 0, 255]
            } else {
                [0, 0, 255, 255]
            };
            let pixels = RgbaImage::from_pixel(4, 4, image::Rgba(color));
            encoder
                .encode_frame(image::Frame::from_parts(
                    pixels,
                    0,
                    0,
                    image::Delay::from_numer_denom_ms(80, 1),
                ))
                .unwrap();
        }
        drop(encoder);
        bytes
    }

    #[test]
    fn gif_retains_frame_delay_repeat_and_first_frame() {
        let finite = animated_gif(2, Some(image::codecs::gif::Repeat::Finite(2)));
        let page = decode_archive_page(&finite, "comic.gif", 4, true).unwrap();
        let frames = page.animation.unwrap();
        assert_eq!(page.repeat, Some(3));
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0].delay, Duration::from_millis(80));
        assert_eq!(page.image, frames[0].image);
        assert_ne!(page.image, frames[1].image);

        for (repeat, expected) in [
            (None, Some(1)),
            (Some(image::codecs::gif::Repeat::Infinite), None),
        ] {
            let data = animated_gif(2, repeat);
            let page = decode_archive_page(&data, "comic.gif", 4, true).unwrap();
            assert!(page.animation.is_some());
            assert_eq!(page.repeat, expected);
        }
    }

    #[test]
    fn long_animation_returns_the_first_frame() {
        let data = animated_gif(MAX_ANIMATION_FRAMES + 1, None);
        let page = decode_archive_page(&data, "comic.gif", 4, true).unwrap();
        assert!(page.animation.is_none());
        assert_eq!(page.image.get_pixel(0, 0).0, [255, 0, 0, 255]);
    }
}
