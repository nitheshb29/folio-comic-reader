use image::RgbaImage;

use super::{Layout, Panel};

#[derive(Clone, Copy)]
struct Region {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
}

struct Ink {
    pixels: Vec<u32>,
    width: usize,
    height: usize,
}

#[derive(Clone, Copy)]
enum Axis {
    Rows,
    Columns,
}

fn tone(pixel: &image::Rgba<u8>) -> i8 {
    let alpha = pixel.0[3] as f32 / 255.0;
    let [red, green, blue] = [0, 1, 2].map(|c| pixel.0[c] as f32 * alpha + 255.0 * (1.0 - alpha));
    let min = red.min(green).min(blue);
    let max = red.max(green).max(blue);
    if min >= 224.0 && max - min < 32.0 {
        1
    } else if max <= 25.0 {
        -1
    } else {
        0
    }
}

impl Ink {
    fn new(image: &RgbaImage) -> Self {
        let (width, height) = (image.width() as usize, image.height() as usize);
        let mut dark = 0;
        for x in 0..image.width() {
            dark += usize::from(tone(image.get_pixel(x, 0)) == -1);
            dark += usize::from(tone(image.get_pixel(x, image.height() - 1)) == -1);
        }
        for y in 1..image.height() - 1 {
            dark += usize::from(tone(image.get_pixel(0, y)) == -1);
            dark += usize::from(tone(image.get_pixel(image.width() - 1, y)) == -1);
        }
        let paper = if dark > width + height - 2 { -1 } else { 1 };

        // A summed-area table makes checking any row, column, or region constant time.
        let stride = width + 1;
        let mut pixels = vec![0; stride * (height + 1)];
        for y in 0..height {
            let mut row = 0;
            for x in 0..width {
                row += u32::from(tone(image.get_pixel(x as u32, y as u32)) != paper);
                pixels[(y + 1) * stride + x + 1] = pixels[y * stride + x + 1] + row;
            }
        }
        Self {
            pixels,
            width,
            height,
        }
    }

    fn count(&self, left: usize, top: usize, right: usize, bottom: usize) -> u32 {
        let stride = self.width + 1;
        (self.pixels[bottom * stride + right] - self.pixels[top * stride + right])
            - (self.pixels[bottom * stride + left] - self.pixels[top * stride + left])
    }

    fn cuts(&self, region: Region, axis: Axis, interrupted: bool) -> Vec<usize> {
        let (start, end, length, cross, fraction) = match axis {
            Axis::Rows => (
                region.top,
                region.bottom,
                self.height,
                region.right - region.left,
                0.085,
            ),
            Axis::Columns => (
                region.left,
                region.right,
                self.width,
                region.bottom - region.top,
                0.105,
            ),
        };
        let min_panel = (length as f32 * fraction).round() as usize;
        let reach = 6.max((length as f32 * 0.022).round() as usize);
        let ink_limit = if interrupted { 0.16 } else { 0.012 };
        let projection: Vec<f32> = (start..end)
            .map(|line| {
                let ink = match axis {
                    Axis::Rows => self.count(region.left, line, region.right, line + 1),
                    Axis::Columns => self.count(line, region.top, line + 1, region.bottom),
                };
                ink as f32 / cross as f32
            })
            .collect();

        let mut cuts = Vec::new();
        let mut previous = 0;
        let mut i = 0;
        while i < projection.len() {
            if projection[i] > ink_limit {
                i += 1;
                continue;
            }
            let gap = i;
            while i < projection.len() && projection[i] <= ink_limit {
                i += 1;
            }
            let middle = (gap + i) / 2;
            if middle - previous < min_panel || projection.len() - middle < min_panel {
                continue;
            }
            let narrow = !interrupted
                && gap > 0
                && i < projection.len()
                && projection[gap] <= 0.008
                && projection[gap - 1] <= 0.33
                && projection[i] <= 0.33;
            if i - gap < 2 && !narrow {
                continue;
            }
            let leading = &projection[gap.saturating_sub(reach)..gap];
            let trailing = &projection[i..(i + reach).min(projection.len())];
            if leading.iter().any(|&ink| ink >= 0.26) && trailing.iter().any(|&ink| ink >= 0.26) {
                cuts.push(start + middle);
                previous = middle;
            }
        }
        cuts
    }

    fn framed(
        &self,
        Region {
            mut left,
            mut top,
            mut right,
            mut bottom,
        }: Region,
    ) -> bool {
        while top < bottom && self.count(left, top, right, top + 1) == 0 {
            top += 1;
        }
        if top == bottom {
            return false;
        }
        while self.count(left, bottom - 1, right, bottom) == 0 {
            bottom -= 1;
        }
        while self.count(left, top, left + 1, bottom) == 0 {
            left += 1;
        }
        while self.count(right - 1, top, right, bottom) == 0 {
            right -= 1;
        }
        let (width, height) = (right - left, bottom - top);
        if (width as f32) < self.width as f32 * 0.12 || (height as f32) < self.height as f32 * 0.09
        {
            return false;
        }
        let depth = ((width.min(height) as f32 * 0.04).round() as usize).clamp(2, 8);
        let mut sides = [0_u32; 4];
        for i in 0..depth {
            sides[0] = sides[0].max(self.count(left, top + i, right, top + i + 1));
            sides[1] = sides[1].max(self.count(left, bottom - i - 1, right, bottom - i));
            sides[2] = sides[2].max(self.count(left + i, top, left + i + 1, bottom));
            sides[3] = sides[3].max(self.count(right - i - 1, top, right - i, bottom));
        }
        [width, width, height, height]
            .iter()
            .zip(sides)
            .filter(|&(&side, edge)| edge as f32 / side as f32 >= 0.56)
            .count()
            >= 3
    }

    fn split(&self, region: Region, depth: usize, count: &mut usize) -> Option<Layout> {
        for axis in [Axis::Rows, Axis::Columns] {
            let cuts = self.cuts(region, axis, false);
            if cuts.is_empty() {
                continue;
            }
            if depth >= 5 {
                return None;
            }
            let (start, end) = match axis {
                Axis::Rows => (region.top, region.bottom),
                Axis::Columns => (region.left, region.right),
            };
            let mut children = Vec::with_capacity(cuts.len() + 1);
            let mut previous = start;
            for next in cuts.into_iter().chain(std::iter::once(end)) {
                let child = match axis {
                    Axis::Rows => Region {
                        top: previous,
                        bottom: next,
                        ..region
                    },
                    Axis::Columns => Region {
                        left: previous,
                        right: next,
                        ..region
                    },
                };
                children.push(self.split(child, depth + 1, count)?);
                previous = next;
            }
            return Some(match axis {
                Axis::Rows => Layout::Rows(children),
                Axis::Columns => Layout::Columns(children),
            });
        }

        *count += 1;
        if *count > 12
            || !self.framed(region)
            || !self.cuts(region, Axis::Rows, true).is_empty()
            || !self.cuts(region, Axis::Columns, true).is_empty()
        {
            return None;
        }

        let overlap = self.width.max(self.height) as f32 * 0.004;
        Some(Layout::Panel(Panel::from_edges(
            (region.left as f32 - overlap) / self.width as f32,
            (region.top as f32 - overlap) / self.height as f32,
            (region.right as f32 + overlap) / self.width as f32,
            (region.bottom as f32 + overlap) / self.height as f32,
        )))
    }
}

pub(super) fn detect(image: &RgbaImage) -> Option<Layout> {
    if image.width().min(image.height()) < 40 {
        return None;
    }
    let ink = Ink::new(image);
    let mut count = 0;
    let layout = ink.split(
        Region {
            left: 0,
            top: 0,
            right: ink.width,
            bottom: ink.height,
        },
        0,
        &mut count,
    )?;
    (count > 1).then_some(layout)
}
