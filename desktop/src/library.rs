use std::{
    fs::{self, File, OpenOptions},
    io::{BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use anyhow::{Context, Result, ensure};
use image::RgbaImage;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sha2::{Digest, Sha256};
use tempfile::{NamedTempFile, TempDir};

use crate::formats::{Comic, identify};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Book {
    pub id: String,
    pub title: String,
    pub format: String,
    pub pages: usize,
    pub page: usize,
    pub rtl: bool,
    pub selected_at: u64,
    pub size: u64,
}

#[derive(Clone)]
pub struct Library {
    root: PathBuf,
    _lock: Arc<File>,
}

impl Library {
    pub fn open(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(root.join("books")).context("Could not open the Folio library")?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(root.join("library.lock"))?;
        lock.try_lock()
            .context("This Folio library is already open")?;
        Ok(Self {
            root,
            _lock: Arc::new(lock),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn list(&self) -> Result<Vec<Book>> {
        let mut books = Vec::new();
        for entry in fs::read_dir(self.root.join("books"))? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(id) = name.to_str().filter(|id| valid_id(id)) else {
                continue;
            };
            let book: Book = read_json(&entry.path().join("book.json"))
                .with_context(|| format!("Could not read library entry {id}"))?;
            ensure!(
                book.id == id && book.pages > 0 && book.page < book.pages,
                "Invalid library entry {id}"
            );
            ensure!(
                matches!(book.format.as_str(), "cbz" | "cbr" | "pdf"),
                "Invalid comic format for {id}"
            );
            books.push(book);
        }
        books.sort_by(|a, b| {
            b.selected_at
                .cmp(&a.selected_at)
                .then_with(|| a.title.cmp(&b.title))
        });
        Ok(books)
    }

    fn directory(&self, id: &str) -> PathBuf {
        self.root.join("books").join(id)
    }

    pub fn source(&self, book: &Book) -> PathBuf {
        self.directory(&book.id)
            .join(format!("source.{}", book.format))
    }

    pub fn cover(&self, id: &str) -> Result<RgbaImage> {
        Ok(image::open(self.directory(id).join("cover.png"))?.into_rgba8())
    }

    pub fn save(&self, book: &Book) -> Result<()> {
        write_json(&self.directory(&book.id).join("book.json"), book)
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        ensure!(valid_id(id), "Invalid comic identifier");
        let directory = self.directory(id);
        ensure!(
            !fs::symlink_metadata(&directory)?.is_symlink(),
            "Invalid comic location"
        );
        let temporary = TempDir::new_in(self.root.join("books"))?;
        fs::rename(directory, temporary.path().join("removed"))?;
        temporary
            .close()
            .context("Could not clear the removed comic's files")
    }

    pub fn import(
        &self,
        original: &Path,
        title: Option<String>,
        expected: Option<&str>,
        active: impl Fn() -> bool,
    ) -> Result<Book> {
        let metadata = fs::metadata(original).context("Could not access this file")?;
        ensure!(metadata.is_file(), "Choose a CBZ, CBR, or PDF file");
        let mut input = File::open(original)?;
        let mut header = Vec::with_capacity(1024);
        (&mut input).take(1024).read_to_end(&mut header)?;
        let format = identify(&header)?;
        let maximum = match format {
            "cbr" => 256 * 1024 * 1024,
            "pdf" => 1024 * 1024 * 1024,
            _ => 2 * 1024 * 1024 * 1024_u64,
        };
        ensure!(
            metadata.len() <= maximum,
            "This {} exceeds Folio's {} MiB limit",
            format.to_uppercase(),
            maximum / 1024 / 1024
        );

        let staging = tempfile::Builder::new()
            .prefix(".import-")
            .tempdir_in(self.root.join("books"))?;
        let copied = staging.path().join(format!("source.{format}"));
        let mut output = File::create(&copied)?;
        let mut hasher = Sha256::new();
        hasher.update(&header);
        output.write_all(&header)?;
        let mut size = header.len() as u64;
        let mut buffer = vec![0_u8; 256 * 1024];
        loop {
            ensure!(active(), "Import canceled");
            let read = input.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            size += read as u64;
            ensure!(size <= maximum, "This comic exceeds Folio's size limit");
            let bytes = &buffer[..read];
            hasher.update(bytes);
            output.write_all(bytes)?;
        }
        output.sync_all()?;
        drop(output);
        let id = format!("{:x}", hasher.finalize());
        ensure!(
            expected.is_none_or(|expected| id == expected),
            "Received comic failed verification"
        );
        let destination = self.directory(&id);
        if destination.is_dir() {
            return read_json(&destination.join("book.json"));
        }

        let mut comic = Comic::open(&copied)?;
        ensure!(comic.format() == format, "The comic changed during import");
        let pages = comic.page_count();
        ensure!(pages > 0, "No comic pages found");
        ensure!(active(), "Import canceled");
        comic
            .render(0, 330)?
            .save(staging.path().join("cover.png"))?;
        drop(comic);
        ensure!(active(), "Import canceled");
        let title = title
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| {
                original
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            });
        let book = Book {
            id,
            title,
            format: format.into(),
            pages,
            page: 0,
            rtl: false,
            selected_at: now(),
            size,
        };
        write_json(&staging.path().join("book.json"), &book)?;
        match fs::rename(staging.path(), &destination) {
            Ok(()) => Ok(book),
            Err(_) if destination.is_dir() => read_json(&destination.join("book.json")),
            Err(error) => Err(error).context("Could not save the comic to the library"),
        }
    }
}

fn valid_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    Ok(serde_json::from_reader(BufReader::new(File::open(path)?))?)
}

pub fn write_json(path: &Path, contents: &impl Serialize) -> Result<()> {
    let mut temporary = NamedTempFile::new_in(path.parent().context("Missing data folder")?)?;
    serde_json::to_writer(&mut temporary, contents)?;
    temporary.as_file().sync_all()?;
    temporary.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use image::{DynamicImage, ImageFormat, Rgba};
    use zip::{ZipWriter, write::SimpleFileOptions};

    use super::*;

    #[test]
    fn renamed_import_resumes_after_reopen_and_keeps_original() -> Result<()> {
        let temporary = TempDir::new()?;
        let original = temporary.path().join("original.cbz");
        let renamed = temporary.path().join("renamed.cbz");
        let root = temporary.path().join("folio");
        let mut zipped = ZipWriter::new(File::create(&original)?);
        let mut pixels = Cursor::new(Vec::new());
        let page = RgbaImage::from_pixel(64, 80, Rgba([50, 10, 130, 255]));
        DynamicImage::from(page).write_to(&mut pixels, ImageFormat::Png)?;
        for name in ["1.png", "2.png"] {
            zipped.start_file(name, SimpleFileOptions::default())?;
            zipped.write_all(pixels.get_ref())?;
        }
        zipped.finish()?;
        fs::copy(&original, &renamed)?;

        let library = Library::open(root.clone())?;
        let mut imported = library.import(&original, None, None, || true)?;
        imported.page = 1;
        imported.rtl = true;
        library.save(&imported)?;
        assert!(Library::open(root.clone()).is_err());
        drop(library);

        let library = Library::open(root)?;
        let second = library.import(&renamed, None, None, || true)?;
        assert_eq!(second.id, imported.id);
        assert_eq!(second.page, 1);
        assert!(second.rtl);
        assert_eq!(library.list()?.len(), 1);
        library.remove(&second.id)?;
        assert!(library.list()?.is_empty());
        assert!(original.is_file());
        assert!(renamed.is_file());
        Ok(())
    }
}
