use image::{RgbaImage, imageops};

mod gutters;
#[cfg(feature = "guided-model")]
mod model;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Panel {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Panel {
    fn from_edges(left: f32, top: f32, right: f32, bottom: f32) -> Self {
        let x = left.clamp(0.0, 1.0);
        let y = top.clamp(0.0, 1.0);
        Self {
            x,
            y,
            w: right.clamp(0.0, 1.0) - x,
            h: bottom.clamp(0.0, 1.0) - y,
        }
    }
}

#[derive(Clone)]
pub(crate) enum Layout {
    Panel(Panel),
    Rows(Vec<Self>),
    Columns(Vec<Self>),
}

pub(crate) fn ordered_panels(layout: Option<&Layout>, rtl: bool) -> Vec<Panel> {
    let mut panels = Vec::new();
    if let Some(layout) = layout {
        layout.order(rtl, &mut panels);
    }
    panels
}

impl Layout {
    fn order(&self, rtl: bool, output: &mut Vec<Panel>) {
        match self {
            Self::Panel(panel) => output.push(*panel),
            Self::Columns(children) if rtl => {
                for child in children.iter().rev() {
                    child.order(rtl, output);
                }
            }
            Self::Rows(children) | Self::Columns(children) => {
                for child in children {
                    child.order(rtl, output);
                }
            }
        }
    }
}

/// Identifies readable crops in order, or leaves the image in full-page view.
pub(crate) fn detect_layout(image: &RgbaImage) -> Option<Layout> {
    const SAMPLE_SIDE: u32 = 768;

    let (width, height) = image.dimensions();
    if width.min(height) < 40 {
        return None;
    }
    let long_side = width.max(height);
    let resized;
    let sample = if long_side > SAMPLE_SIDE {
        let scale = SAMPLE_SIDE as f64 / long_side as f64;
        resized = imageops::resize(
            image,
            ((width as f64 * scale).round() as u32).max(1),
            ((height as f64 * scale).round() as u32).max(1),
            imageops::FilterType::Triangle,
        );
        &resized
    } else {
        image
    };

    #[cfg(feature = "guided-model")]
    let layout = model::detect(sample).or_else(|| gutters::detect(sample));
    #[cfg(not(feature = "guided-model"))]
    let layout = gutters::detect(sample);

    layout
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn gutter_panels(image: &RgbaImage, rtl: bool) -> Vec<Panel> {
        let mut ordered = Vec::new();
        if let Some(layout) = gutters::detect(image) {
            layout.order(rtl, &mut ordered);
        }
        ordered
    }

    #[test]
    fn regular_rows_keep_vertical_order_in_both_reading_directions() {
        let mut image = RgbaImage::from_pixel(320, 360, Rgba([255, 255, 255, 255]));
        for x_start in [10, 170] {
            for y_start in [10, 190] {
                for y in y_start..y_start + 160 {
                    for x in x_start..x_start + 140 {
                        image.put_pixel(x, y, Rgba([70, 40, 85, 255]));
                    }
                }
            }
        }
        let ltr = gutter_panels(&image, false);
        assert_eq!(ltr.len(), 4);
        assert!(ltr[0].x < ltr[1].x);
        assert!(ltr[0].y < ltr[2].y);
        let rtl = gutter_panels(&image, true);
        assert_eq!(rtl, vec![ltr[1], ltr[0], ltr[3], ltr[2]]);
        assert!(ltr.iter().all(|p| p.x + p.w <= 1.0 && p.y + p.h <= 1.0));
    }

    #[test]
    fn blank_and_single_panel_images_stay_full_page() {
        let blank = RgbaImage::from_pixel(320, 360, Rgba([255, 255, 255, 255]));
        let mut single = blank.clone();
        for y in 10..350 {
            for x in 10..310 {
                single.put_pixel(x, y, Rgba([60, 30, 45, 255]));
            }
        }
        assert!(gutter_panels(&blank, false).is_empty());
        assert!(gutter_panels(&single, true).is_empty());
    }

    #[test]
    fn narrow_and_staggered_gutters_match_browser_regions() {
        let mut image = RgbaImage::from_pixel(240, 360, Rgba([255, 255, 255, 255]));
        for (left, top, right, bottom) in [
            (0, 0, 240, 65),
            (12, 70, 63, 169),
            (68, 70, 232, 168),
            (0, 170, 66, 350),
            (71, 171, 232, 260),
            (71, 265, 232, 350),
        ] {
            for y in top..bottom {
                for x in left..right {
                    image.put_pixel(x, y, Rgba([128, 128, 128, 255]));
                }
            }
        }
        let ltr = gutter_panels(&image, false);
        assert_eq!(ltr.len(), 6);
        assert_eq!(
            gutter_panels(&image, true),
            [0, 2, 1, 4, 5, 3].map(|i| ltr[i])
        );
    }
}
