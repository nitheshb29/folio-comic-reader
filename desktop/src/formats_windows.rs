use std::path::Path;

use anyhow::{Context, Result, ensure};
use image::RgbaImage;
use windows::Data::Pdf::{PdfDocument, PdfPageRenderOptions};
use windows::Graphics::Imaging::BitmapEncoder;
use windows::Storage::StorageFile;
use windows::Storage::Streams::{DataReader, InMemoryRandomAccessStream};
use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize};
use windows::core::HSTRING;

use super::{MAX_PAGE_BYTES, decode_image, fitted_size};

struct Apartment;

impl Apartment {
    fn initialize() -> Result<Self> {
        // The format adapter is called from a background thread. The guard
        // balances even nested WinRT initializations before that thread exits.
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }
            .context("Initialize Windows document APIs")?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

pub(super) struct Pdf {
    document: PdfDocument,
    pub(super) count: usize,
}

impl Pdf {
    pub(super) fn open(path: &Path) -> Result<Self> {
        let _apartment = Apartment::initialize()?;
        let absolute = std::path::absolute(path)?;
        let file = StorageFile::GetFileFromPathAsync(&HSTRING::from(absolute.as_os_str()))?
            .join()
            .context("Access Windows PDF file")?;
        let document = PdfDocument::LoadFromFileAsync(&file)?
            .join()
            .context("Read PDF. Password-protected PDFs are unsupported")?;
        ensure!(
            !document.IsPasswordProtected()?,
            "Password-protected PDFs are unsupported."
        );
        let count = document.PageCount()? as usize;
        Ok(Self { document, count })
    }

    pub(super) fn render(&self, index: usize, max_width: u32) -> Result<RgbaImage> {
        let _apartment = Apartment::initialize()?;
        let page = self.document.GetPage(index as u32)?;
        let size = page.Size()?;
        ensure!(
            size.Width.is_finite()
                && size.Width > 0.0
                && size.Height.is_finite()
                && size.Height > 0.0,
            "PDF page has invalid dimensions."
        );
        let (width, height) = fitted_size(size.Width.into(), size.Height.into(), max_width, true);
        let options = PdfPageRenderOptions::new()?;
        options.SetDestinationWidth(width)?;
        options.SetDestinationHeight(height)?;
        options.SetBitmapEncoderId(BitmapEncoder::PngEncoderId()?)?;
        let stream = InMemoryRandomAccessStream::new()?;
        page.RenderWithOptionsToStreamAsync(&stream, &options)?
            .join()
            .context("Rasterize PDF page")?;
        page.Close()?;

        let size = stream.Size()?;
        ensure!(
            size > 0 && size <= MAX_PAGE_BYTES,
            "PDF page render returned an invalid size."
        );
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
        let loaded = reader.LoadAsync(size as u32)?.join()?;
        ensure!(u64::from(loaded) == size, "PDF page render was incomplete.");
        let mut bytes = vec![0; size as usize];
        reader.ReadBytes(&mut bytes)?;
        decode_image(&bytes, "PDF page.png", max_width)
    }
}
