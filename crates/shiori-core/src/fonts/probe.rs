//! PDFium operations used for every code and every outline in a font.
//! The worker calls the numeric PDFium exports directly and reads text
//! units and points in batches. This avoids building JS argument lists
//! and copying separate out-parameters for every point through pdfium-render.
//! Deciding what counts and how to hash it stays in reach and id.

use crate::{Lib, TextPage};
use pdfium_render::prelude::{
    FPDF_DOCUMENT, FPDF_FONT, FPDF_GLYPHPATH, FPDF_PAGE, FPDF_PAGEOBJECT,
};
use std::os::raw::{c_double, c_uint};

#[cfg(not(target_arch = "wasm32"))]
pub(super) unsafe fn insert_codes(
    lib: &Lib,
    document: FPDF_DOCUMENT,
    page: FPDF_PAGE,
    font: FPDF_FONT,
    size: f32,
    y: c_double,
    codes: &[c_uint],
) -> FPDF_PAGEOBJECT {
    let object = lib.FPDFPageObj_CreateTextObj(document, font, size);
    if object.is_null() {
        return object;
    }
    // Position the empty object. Transforming a filled row makes PDFium
    // calculate the positions of all its characters a second time.
    lib.FPDFPageObj_Transform(object, 1.0, 0.0, 0.0, 1.0, 0.0, y);
    if lib.FPDFText_SetCharcodes(object, codes.as_ptr(), codes.len() as _) == 0 {
        lib.FPDFPageObj_Destroy(object);
        return std::ptr::null_mut();
    }
    // Inserted, the object is the page's and closes with it; an insert
    // that fails frees it.
    if lib.FPDFPage_InsertObject(page, object) == 0 {
        return std::ptr::null_mut();
    }
    object
}

#[cfg(target_arch = "wasm32")]
pub(super) fn insert_codes(
    _: &Lib,
    document: FPDF_DOCUMENT,
    page: FPDF_PAGE,
    font: FPDF_FONT,
    size: f32,
    y: c_double,
    codes: &[c_uint],
) -> FPDF_PAGEOBJECT {
    super::with_font_host(|host| {
        host.insert_codes(
            document as usize,
            page as usize,
            font as usize,
            size,
            y,
            codes,
        ) as FPDF_PAGEOBJECT
    })
}

/// Visit actual text units and, when requested, codes without Unicode.
#[cfg(not(target_arch = "wasm32"))]
pub(super) unsafe fn read_units(
    lib: &Lib,
    text: &TextPage,
    include_map_errors: bool,
    mut emit: impl FnMut(i32, FPDF_PAGEOBJECT, u32, bool),
) {
    for i in 0..lib.FPDFText_CountChars(text.handle).max(0) {
        let error = lib.FPDFText_HasUnicodeMapError(text.handle, i) == 1;
        if (include_map_errors || !error) && lib.FPDFText_IsGenerated(text.handle, i) != 1 {
            emit(
                i,
                lib.FPDFText_GetTextObject(text.handle, i),
                lib.FPDFText_GetUnicode(text.handle, i),
                error,
            );
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub(super) unsafe fn read_units(
    lib: &Lib,
    text: &TextPage,
    include_map_errors: bool,
    mut emit: impl FnMut(i32, FPDF_PAGEOBJECT, u32, bool),
) {
    let count = lib.FPDFText_CountChars(text.handle).max(0);
    super::with_font_host(|host| {
        const BATCH: usize = 256;
        let mut units = [[0; 3]; BATCH];
        for first in (0..count).step_by(BATCH) {
            let slice = &mut units[..BATCH.min((count - first) as usize)];
            host.probe_units(text.handle as usize, first, include_map_errors, slice);
            for (offset, &[object, unicode, error]) in slice.iter().enumerate() {
                if object != 0 {
                    emit(
                        first + offset as i32,
                        object as FPDF_PAGEOBJECT,
                        unicode,
                        error == 1,
                    );
                }
            }
        }
    })
}

pub(super) struct Glyph {
    pub(super) advance: i32,
    path: FPDF_GLYPHPATH,
    pub(super) count: i32,
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) unsafe fn glyph(lib: &Lib, font: FPDF_FONT, unicode: u32) -> Glyph {
    let mut advance = 0f32;
    lib.FPDFFont_GetGlyphWidth(font, unicode, 1000.0, &mut advance);
    let path = lib.FPDFFont_GetGlyphPath(font, unicode, 1000.0);
    let count = if path.is_null() {
        -1
    } else {
        lib.FPDFGlyphPath_CountGlyphSegments(path)
    };
    Glyph {
        advance: advance.round() as i32,
        path,
        count,
    }
}

#[cfg(target_arch = "wasm32")]
pub(super) fn glyph(_: &Lib, font: FPDF_FONT, unicode: u32) -> Glyph {
    let (advance, path, count) =
        super::with_font_host(|host| host.glyph(font as usize, unicode, 1000.0));
    Glyph {
        advance: advance.round() as i32,
        path: path as FPDF_GLYPHPATH,
        count,
    }
}

/// A segment's type, point and closure. None for a missing segment or point.
type Segment = Option<(i32, f32, f32, i32)>;

#[cfg(not(target_arch = "wasm32"))]
pub(super) unsafe fn segments(lib: &Lib, glyph: Glyph, mut emit: impl FnMut(Segment)) {
    for i in 0..glyph.count {
        let segment = lib.FPDFGlyphPath_GetGlyphPathSegment(glyph.path, i);
        let (mut x, mut y) = (0f32, 0f32);
        if segment.is_null() || lib.FPDFPathSegment_GetPoint(segment, &mut x, &mut y) == 0 {
            emit(None);
        } else {
            emit(Some((
                lib.FPDFPathSegment_GetType(segment),
                x,
                y,
                lib.FPDFPathSegment_GetClose(segment),
            )));
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub(super) fn segments(_: &Lib, glyph: Glyph, mut emit: impl FnMut(Segment)) {
    super::with_font_host(|host| {
        // Bounded even for exceptionally detailed outlines.
        const BATCH: usize = 64;
        let mut points = [[0f32; 4]; BATCH];
        for first in (0..glyph.count).step_by(BATCH) {
            let slice = &mut points[..BATCH.min((glyph.count - first) as usize)];
            host.glyph_segments(glyph.path as usize, first, slice);
            for &[kind, x, y, close] in slice.iter() {
                emit((!kind.is_nan()).then_some((kind as i32, x, y, close as i32)));
            }
        }
    });
}
