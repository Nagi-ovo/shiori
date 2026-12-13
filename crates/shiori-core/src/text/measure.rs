//! The PDFium values for one character. The worker transfers them together,
//! borrowing fixed-size arrays for one call. The page still owns the handles.

use crate::{Lib, TextPage};
use pdfium_render::prelude::{FPDF_FONT, FPDF_PAGEOBJECT, FS_MATRIX, FS_RECTF};

pub(super) struct Character {
    pub(super) origin: (f32, f32),
    pub(super) rect: FS_RECTF,
    pub(super) matrix: FS_MATRIX,
    pub(super) unicode: u32,
    pub(super) hyphen: bool,
    pub(super) map_error: bool,
    pub(super) generated: bool,
    pub(super) font_size: f32,
    pub(super) font: FPDF_FONT,
    object: FPDF_PAGEOBJECT,
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) unsafe fn read(text: &TextPage<'_>, i: i32) -> Character {
    let (lib, tp) = (text.lib, text.handle);
    let (mut x, mut y) = (0.0, 0.0);
    let mut rect = FS_RECTF {
        left: 0.0,
        top: 0.0,
        right: 0.0,
        bottom: 0.0,
    };
    let mut matrix = FS_MATRIX {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };
    lib.FPDFText_GetCharOrigin(tp, i, &mut x, &mut y);
    lib.FPDFText_GetLooseCharBox(tp, i, &mut rect);
    lib.FPDFText_GetMatrix(tp, i, &mut matrix);
    let object = lib.FPDFText_GetTextObject(tp, i);
    Character {
        origin: (x as f32, y as f32),
        rect,
        matrix,
        unicode: lib.FPDFText_GetUnicode(tp, i),
        hyphen: lib.FPDFText_IsHyphen(tp, i) == 1,
        map_error: lib.FPDFText_HasUnicodeMapError(tp, i) == 1,
        generated: lib.FPDFText_IsGenerated(tp, i) == 1,
        font_size: lib.FPDFText_GetFontSize(tp, i) as f32,
        font: if object.is_null() {
            std::ptr::null_mut()
        } else {
            lib.FPDFTextObj_GetFont(object)
        },
        object,
    }
}

#[cfg(target_arch = "wasm32")]
pub(super) fn read(text: &TextPage<'_>, i: i32) -> Character {
    let mut origin = [0.0; 2];
    let mut rect = [0.0; 4];
    let mut matrix = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let mut info = [0; 6];
    let font_size = crate::fonts::with_font_host(|host| {
        host.measure_character(
            text.handle as usize,
            i,
            &mut origin,
            &mut rect,
            &mut matrix,
            &mut info,
        )
    });
    let [left, top, right, bottom] = rect;
    let [a, b, c, d, e, f] = matrix;
    let [unicode, hyphen, map_error, generated, object, font] = info;
    Character {
        origin: origin.into(),
        rect: FS_RECTF {
            left,
            top,
            right,
            bottom,
        },
        matrix: FS_MATRIX { a, b, c, d, e, f },
        unicode,
        hyphen: hyphen == 1,
        map_error: map_error == 1,
        generated: generated == 1,
        font_size,
        font: font as FPDF_FONT,
        object: object as FPDF_PAGEOBJECT,
    }
}

impl Character {
    /// Never use an unmapped CID as a Unicode width lookup.
    pub(super) unsafe fn width(&self, _lib: &Lib) -> Option<f32> {
        if self.map_error || self.font.is_null() {
            return None;
        }
        #[cfg(target_arch = "wasm32")]
        {
            crate::fonts::with_font_host(|host| {
                host.character_width(self.object as usize, self.font as usize, self.unicode)
            })
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            let (mut size, mut width) = (0.0, 0.0);
            (_lib.FPDFTextObj_GetFontSize(self.object, &mut size) != 0
                && _lib.FPDFFont_GetGlyphWidth(self.font, self.unicode, size, &mut width) != 0)
                .then_some(width)
        }
    }
}
