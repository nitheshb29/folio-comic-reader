use std::sync::{Arc, OnceLock};

use image::RgbaImage;
use tract_onnx::prelude::*;

use super::{Layout, Panel};

const SIZE: usize = 640;
const WEIGHTS: &[u8] = include_bytes!("../../assets/folio-panel-model.onnx");

struct Letterbox {
    x: usize,
    y: usize,
    width: usize,
    height: usize,
}

#[derive(Clone, Copy)]
struct Bounds {
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
}

impl Bounds {
    fn width(self) -> f32 {
        self.right - self.left
    }

    fn height(self) -> f32 {
        self.bottom - self.top
    }

    fn area(self) -> f32 {
        self.width() * self.height()
    }

    fn intersection(self, other: Self) -> f32 {
        (self.right.min(other.right) - self.left.max(other.left)).max(0.0)
            * (self.bottom.min(other.bottom) - self.top.max(other.top)).max(0.0)
    }

    fn union(self, other: Self) -> Self {
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }
}

struct Detection {
    bounds: Bounds,
    score: f32,
}

struct Group {
    bounds: Bounds,
    layout: Layout,
}

fn suppress_overlaps(mut hits: Vec<Detection>) -> Vec<Bounds> {
    hits.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept = Vec::new();
    for hit in hits {
        let bounds = hit.bounds;
        if kept.iter().any(|&other: &Bounds| {
            let shared = bounds.intersection(other);
            shared / (bounds.area() + other.area() - shared) > 0.5
        }) {
            continue;
        }
        kept.push(bounds);
    }
    kept
}

fn arrange(groups: &[&Group]) -> Option<Layout> {
    if groups.len() == 1 {
        return Some(groups[0].layout.clone());
    }

    for rows in [true, false] {
        let start = |b: Bounds| if rows { b.top } else { b.left };
        let end = |b: Bounds| if rows { b.bottom } else { b.right };
        let mut sorted = groups.to_vec();
        sorted.sort_by(|a, b| start(a.bounds).total_cmp(&start(b.bounds)));
        let (&first, rest) = sorted.split_first()?;
        let mut sections = vec![vec![first]];
        let mut edge = first.bounds;
        for &group in rest {
            let bounds = group.bounds;
            let shared_width = edge.right.min(bounds.right) - edge.left.max(bounds.left);
            let aligned = rows && shared_width >= 0.68 * edge.width().min(bounds.width());
            let overlap = if aligned {
                (0.28 * edge.height().min(bounds.height())).clamp(0.027, 0.055)
            } else {
                0.027
            };
            if start(bounds) >= end(edge) - overlap {
                sections.push(vec![group]);
                edge = bounds;
            } else {
                sections.last_mut()?.push(group);
                if end(bounds) > end(edge) {
                    edge = bounds;
                }
            }
        }
        if sections.len() < 2 {
            continue;
        }
        if let Some(children) = sections.iter().map(|section| arrange(section)).collect() {
            return Some(if rows {
                Layout::Rows(children)
            } else {
                Layout::Columns(children)
            });
        }
    }
    None
}

fn group_panel(
    index: usize,
    boxes: &[Bounds],
    frames: &[Bounds],
    children: &[Vec<usize>],
) -> Option<Group> {
    let bounds = boxes[index];
    let frame = frames[index];
    let panel = Layout::Panel(Panel::from_edges(
        frame.left - 0.012,
        frame.top - 0.012,
        frame.right + 0.012,
        frame.bottom + 0.012,
    ));
    let insets = &children[index];
    if insets.is_empty() {
        return Some(Group {
            bounds,
            layout: panel,
        });
    }

    let nested = insets
        .iter()
        .map(|&child| group_panel(child, boxes, frames, children))
        .collect::<Option<Vec<_>>>()?;
    let sequence = arrange(&nested.iter().collect::<Vec<_>>())?;
    let inset = boxes[insets[0]];
    let layout = if insets.len() == 1 && inset.top - bounds.top <= bounds.height() * 0.16 {
        if inset.left + inset.right < bounds.left + bounds.right {
            Layout::Columns(vec![sequence, panel])
        } else {
            Layout::Columns(vec![panel, sequence])
        }
    } else {
        Layout::Rows(vec![panel, sequence])
    };
    Some(Group { bounds, layout })
}

fn decode(predictions: &[f32], letterbox: Letterbox) -> Option<Layout> {
    if predictions.len() % 6 != 0 {
        return None;
    }
    let anchors = predictions.len() / 6;
    let mut panels = Vec::new();
    let mut balloons = Vec::new();
    for i in 0..anchors {
        let panel = predictions[4 * anchors + i];
        let balloon = predictions[5 * anchors + i];
        if panel < 0.4 && balloon < 0.45 {
            continue;
        }
        let cx = predictions[i] - letterbox.x as f32;
        let cy = predictions[anchors + i] - letterbox.y as f32;
        let w = predictions[2 * anchors + i];
        let h = predictions[3 * anchors + i];
        let width = letterbox.width as f32;
        let height = letterbox.height as f32;
        let bounds = Bounds {
            left: ((cx - w / 2.0) / width).clamp(0.0, 1.0),
            top: ((cy - h / 2.0) / height).clamp(0.0, 1.0),
            right: ((cx + w / 2.0) / width).clamp(0.0, 1.0),
            bottom: ((cy + h / 2.0) / height).clamp(0.0, 1.0),
        };
        if panel >= 0.4
            && bounds.area() >= 0.009
            && bounds.width() >= 0.05
            && bounds.height() >= 0.05
        {
            panels.push(Detection {
                bounds,
                score: panel,
            });
        }
        if balloon >= 0.45 && bounds.area() >= 0.0002 {
            balloons.push(Detection {
                bounds,
                score: balloon,
            });
        }
    }
    let boxes = suppress_overlaps(panels);
    if !(2..=12).contains(&boxes.len()) {
        return None;
    }

    let mut frames = boxes.clone();
    for balloon in suppress_overlaps(balloons) {
        let mut owner: Option<usize> = None;
        let mut best = 0.0;
        for (index, bounds) in boxes.iter().enumerate() {
            let coverage = balloon.intersection(*bounds) / balloon.area();
            if coverage > best + 0.04
                || owner.is_some_and(|other| {
                    coverage >= best - 0.04 && bounds.area() < boxes[other].area()
                })
            {
                owner = Some(index);
                best = coverage;
            }
        }
        let owner = owner.filter(|_| best >= 0.15)?;
        frames[owner] = frames[owner].union(balloon);
    }

    let mut roots = Vec::new();
    let mut children = vec![Vec::new(); boxes.len()];
    for (index, bounds) in boxes.iter().enumerate() {
        let parent = boxes
            .iter()
            .enumerate()
            .filter(|(_, other)| {
                bounds.area() <= other.area() * 0.55
                    && bounds.intersection(**other) >= bounds.area() * 0.8
            })
            .min_by(|(_, a), (_, b)| a.area().total_cmp(&b.area()));
        if let Some((parent, _)) = parent {
            children[parent].push(index);
        } else {
            roots.push(index);
        }
    }
    let groups = roots
        .into_iter()
        .map(|index| group_panel(index, &boxes, &frames, &children))
        .collect::<Option<Vec<_>>>()?;
    arrange(&groups.iter().collect::<Vec<_>>())
}

fn input(image: &RgbaImage) -> (Vec<f32>, Letterbox) {
    let (width, height) = image.dimensions();
    let scale = SIZE as f64 / width.max(height) as f64;
    let w = ((width as f64 * scale).round() as usize).max(1);
    let h = ((height as f64 * scale).round() as usize).max(1);
    let letterbox = Letterbox {
        x: (SIZE - w) / 2,
        y: (SIZE - h) / 2,
        width: w,
        height: h,
    };
    let plane = SIZE * SIZE;
    let mut pixels = vec![114.0 / 255.0; 3 * plane];
    let source = |i: usize, original: u32, scaled: usize| {
        (((i as f32 + 0.5) * original as f32) / scaled as f32 - 0.5)
            .clamp(0.0, (original - 1) as f32)
    };
    let rgb = |x, y, channel: usize| {
        let p = image.get_pixel(x, y);
        114.0 + (p[channel] as f32 - 114.0) * (p[3] as f32 / 255.0)
    };
    for y in 0..h {
        let sy = source(y, height, h);
        let y0 = sy.floor() as u32;
        let y1 = (y0 + 1).min(height - 1);
        let fy = sy - y0 as f32;
        for x in 0..w {
            let sx = source(x, width, w);
            let x0 = sx.floor() as u32;
            let x1 = (x0 + 1).min(width - 1);
            let fx = sx - x0 as f32;
            let destination = (letterbox.y + y) * SIZE + letterbox.x + x;
            for channel in 0..3 {
                let upper = rgb(x0, y0, channel) * (1.0 - fx) + rgb(x1, y0, channel) * fx;
                let lower = rgb(x0, y1, channel) * (1.0 - fx) + rgb(x1, y1, channel) * fx;
                pixels[channel * plane + destination] = (upper * (1.0 - fy) + lower * fy) / 255.0;
            }
        }
    }
    (pixels, letterbox)
}

fn session() -> Option<&'static Arc<TypedRunnableModel>> {
    static MODEL: OnceLock<Option<Arc<TypedRunnableModel>>> = OnceLock::new();
    MODEL
        .get_or_init(|| {
            let mut bytes = WEIGHTS;
            tract_onnx::onnx()
                .model_for_read(&mut bytes)
                .ok()?
                .into_optimized()
                .ok()?
                .into_runnable()
                .ok()
        })
        .as_ref()
}

pub(super) fn detect(image: &RgbaImage) -> Option<Layout> {
    if image.width().min(image.height()) < 40 {
        return None;
    }
    let model = session()?;
    let (pixels, letterbox) = input(image);
    let input = Tensor::from_shape(&[1, 3, SIZE, SIZE], &pixels).ok()?;
    let output = model.run(tvec!(input.into())).ok()?;
    let output = output.first()?;
    if !matches!(output.shape(), [1, 6, anchors] if *anchors > 0) {
        return None;
    }
    let view = output.as_plain_ram()?;
    decode(view.as_slice::<f32>().ok()?, letterbox)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_weights_run_on_the_native_cpu() {
        let model = session().expect("the embedded ONNX graph must initialize");
        let pixels = vec![114.0_f32 / 255.0; 3 * SIZE * SIZE];
        let input = Tensor::from_shape(&[1, 3, SIZE, SIZE], &pixels).unwrap();
        let output = model.run(tvec!(input.into())).unwrap();
        assert_eq!(output[0].shape(), &[1, 6, 8400]);
    }

    #[test]
    fn outputs_keep_balloon_and_invert_columns_only() {
        let boxes = [
            [40.0, 25.0, 315.0, 280.0, 0.94, 0.0],
            [325.0, 25.0, 605.0, 280.0, 0.89, 0.0],
            [40.0, 288.0, 605.0, 435.0, 0.92, 0.0],
            [135.0, 410.0, 610.0, 610.0, 0.93, 0.0],
            [42.0, 26.0, 314.0, 282.0, 0.8, 0.0],
            [275.0, 58.0, 345.0, 92.0, 0.0, 0.9],
        ];
        let predictions: Vec<f32> = (0..6)
            .flat_map(|channel| {
                boxes.iter().map(move |&[l, t, r, b, panel, balloon]| {
                    [(l + r) / 2.0, (t + b) / 2.0, r - l, b - t, panel, balloon][channel]
                })
            })
            .collect();
        let layout = decode(
            &predictions,
            Letterbox {
                x: 0,
                y: 0,
                width: SIZE,
                height: SIZE,
            },
        )
        .unwrap();
        let mut ltr = Vec::new();
        layout.clone().order(false, &mut ltr);
        assert_eq!(ltr.len(), 4);
        assert!(ltr[0].x < ltr[1].x && ltr[2].y < ltr[3].y);
        assert!(ltr[0].x + ltr[0].w > 345.0 / SIZE as f32);
        let mut rtl = Vec::new();
        layout.order(true, &mut rtl);
        assert_eq!(rtl, [ltr[1], ltr[0], ltr[2], ltr[3]]);
    }
}
