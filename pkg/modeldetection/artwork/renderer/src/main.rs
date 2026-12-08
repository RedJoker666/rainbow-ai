use std::io::{self, Read, Write};

fn render() -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let mut svg = Vec::new();
    io::stdin().take(65537).read_to_end(&mut svg)?;
    if svg.len() > 65536 {
        return Err("input limit".into());
    }
    let tree = resvg::usvg::Tree::from_data(&svg, &resvg::usvg::Options::default())?;
    let size = tree.size().to_int_size();
    if size.width() != 512 || size.height() != 512 {
        return Err("invalid dimensions".into());
    }
    let mut pixmap = resvg::tiny_skia::Pixmap::new(size.width(), size.height())
        .ok_or("cannot allocate canvas")?;
    resvg::render(&tree, resvg::tiny_skia::Transform::identity(), &mut pixmap.as_mut());
    Ok(pixmap.encode_png()?)
}

fn main() -> io::Result<()> {
    match render() {
        Ok(png) => io::stdout().write_all(&png),
        Err(_) => std::process::exit(1),
    }
}
