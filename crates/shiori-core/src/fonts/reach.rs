//! What a font dictionary maps: every code it can set, read back.
//!
//! Two dictionaries can share one program and part only at characters the
//! id's fixed probe never asks about: both call a code U+0400, one drawing
//! the program's eacute and the other its egrave (audit B108). Hashing every
//! character there is would cost a call per code point; hashing the ones a
//! page sets would make the id depend on the page read. What a dictionary
//! maps is its own, though, and PDFium will say what that is.
//!
//! PDFium 7881 gives a font handle no dictionary access, no object number
//! and no resource name, but it sets any code in that font: a text object
//! made with the handle and given codes reads back through a text page as
//! the Unicode the dictionary gives each (its /ToUnicode, else the glyph
//! names of its /Encoding and /Differences). That is the dictionary's own
//! mapping, the same in every file and every session, whatever else its file
//! holds. A simple font has 256 codes; a CID font under a CMap of one- and
//! two-byte codes (Identity-H, as nearly every producer writes) up to
//! 65,536, all read.

use std::collections::HashMap;
use std::ops::{Range, RangeInclusive};
use std::os::raw::{c_double, c_uint};

use pdfium_render::prelude::{FPDF_DOCUMENT, FPDF_FONT, FS_RECTF};

use super::id::{answer, Fnv, PROBE, UNMAPPED};
use super::probe;
use crate::open::with_blank_document;
use crate::{Lib, TextPage};

/// Every one- and two-byte code.
const ALL_CODES: Range<c_uint> = 0..0x10000;

/// Each line covers one high byte and every low byte.
const BLOCK: c_uint = 256;

/// The size the codes are set at: a box rounded to 1/100 pt is then one in
/// 1/1000 em.
const SIZE: f32 = 10.0;

/// Where the first line of codes is set, and how far apart the lines are,
/// in points: 20 pt apart the lines of a page stay close enough to the
/// origin for a box to round true.
const TOP: c_double = 900.0;
const LINE_GAP: c_double = 20.0;

/// A page of all 65,536 codes one per line would hold tens of megabytes
/// of text objects in the web worker's heap. Keep 16 blocks per page.
const BLOCKS_PER_PAGE: usize = 16;
const LINES_PER_PAGE: usize = BLOCKS_PER_PAGE * BLOCK as usize;

/// What a text page reads a right-to-left letter back as can be a
/// decomposition: of an Arabic or Hebrew presentation form (U+FE8E as
/// U+0627), or of a high-hamza letter (U+0675 as U+0627 U+0674). Every
/// font is asked about these directly.
const DECOMPOSED: [RangeInclusive<u32>; 3] = [0x675..=0x678, 0xfb1d..=0xfdff, 0xfe70..=0xfefe];

/// What a dictionary maps past the probe (`reach`).
pub(super) struct Reach {
    /// The characters past `PROBE` the codes read back as, and every
    /// `DECOMPOSED` one the dictionary maps, ascending.
    pub(super) beyond: Vec<u32>,
    /// A hash of each half of a UTF-16 pair a code read back as and, for a
    /// font with right-to-left letters, each character a code alone read
    /// back as that its dictionary does not map back, with its box: what
    /// tells apart dictionaries PDFium reads alike.
    pub(super) unverified: Option<u64>,
    /// Every code was read, and back to a character the dictionary maps or
    /// one asked about directly: only then is `beyond` all it maps past the
    /// probe.
    pub(super) established: bool,
    /// Advances in 1/1000 em and outline hashes measured while checking this
    /// dictionary. Keep just the values until its id is complete, never
    /// PDFium glyph handles or measurements from another dictionary.
    pub(super) answers: HashMap<u32, (i32, u64)>,
}

/// A mapped character and, only when its Unicode cannot identify its
/// glyph, the box from its origin in 1/100 pt (1/1000 em at `SIZE`).
struct Read {
    unicode: u32,
    extent: Option<[i32; 4]>,
}

/// Keep the count before filtering controls and map errors. A line giving
/// 256 printable units alone does not prove it covered all 256 codes.
#[derive(Default)]
struct Line {
    reads: Vec<Read>,
    units: usize,
    /// Map errors whose raw value matched the input code at that position.
    unassigned: usize,
}

fn ideograph(u: u32) -> bool {
    matches!(u, 0x3400..=0x4dbf | 0x4e00..=0x9fff)
}

fn han(u: u32) -> bool {
    ideograph(u) || (0x2e80..=0x2fdf).contains(&u) // CJK and Kangxi radicals
}

/// Whether the first reading already accounts for everything a whole
/// page of individual codes could add to `beyond` and `unverified`.
/// PDFium searches a CID font's width table for each code it lays out.
/// With tens of thousands of widths a redundant layout can take seconds.
/// Skip only whole pages so the others keep their neighbours, baselines
/// and box rounding. Always read the first page with its one-byte codes.
unsafe fn already_verified(
    lib: &Lib,
    blank: FPDF_DOCUMENT,
    document: FPDF_DOCUMENT,
    font: FPDF_FONT,
    first: c_uint,
    lines: &[Line],
    maps: &mut impl FnMut(u32) -> bool,
) -> bool {
    if first == 0 || lines.iter().any(|line| line.units != BLOCK as usize) {
        return false;
    }
    // Every unassigned code came back as that code, in order, with the
    // map-error flag. Exclude the ranges where bidi layout can lose it.
    if (0x3000..0xf000).contains(&first) && lines.iter().all(|line| line.unassigned == line.units) {
        return true;
    }
    // Han ideographs and radicals neither mirror nor decompose in a
    // left-to-right run. Any that map back are already in beyond and
    // need no extent, even if the code draws nothing on its own.
    let mut prefixes = Vec::new();
    let mut expected = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if line.reads.len() != line.units
            || !line.reads.iter().all(|r| han(r.unicode))
            || line.reads[0].unicode == line.reads[1].unicode
        {
            return false;
        }
        // In PDFium 7881 the leading byte determines how many bytes a
        // CMap consumes. Two different single-unit results in isolation
        // rule out a split or incomplete code for this high byte. Check
        // any leading neutral radicals through the first strong LTR unit.
        let Some(leading) = line.reads.iter().position(|r| ideograph(r.unicode)) else {
            return false;
        };
        let start = first + i as c_uint * BLOCK;
        for (j, read) in line.reads[..(leading + 1).max(2)].iter().enumerate() {
            let code = start + j as c_uint;
            prefixes.push(code..code + 1);
            expected.push(read.unicode);
        }
    }
    let Some(isolated) = read_codes(lib, blank, document, font, &prefixes, true, |_| false) else {
        return false;
    };
    isolated
        .iter()
        .zip(expected)
        .all(|(line, u)| line.units == 1 && line.reads.len() == 1 && line.reads[0].unicode == u)
        && lines
            .iter()
            .flat_map(|line| &line.reads)
            .all(|r| maps(r.unicode))
}

/// Reads every code `font`'s dictionary can set (see the module docs).
/// `document` is the font's own: the text object takes its font from there.
/// It is set on a page of a blank document of its own, so the file is never
/// touched. All 65,536 codes are read, whatever the font: a simple font's
/// code past 255 is that code's low byte, but PDFium does not say which
/// kind a font is, and a CID font can read its first 512 codes exactly as
/// a simple font would and part from another only further on. A CMap with
/// three- or four-byte codes (rare, and never Identity-H) keeps those past
/// 0xFFFF out.
///
/// Set in a line, a text page lays out a right-to-left run backwards,
/// mirroring the brackets and arrows in it and decomposing what it can, and
/// it forgets that a code there had no Unicode (an unmapped Identity-H code
/// 0x5D0 reads back as U+05D0). A font that maps a right-to-left letter or
/// a `DECOMPOSED` one is read again where needed (`already_verified`), each
/// code on a line of its own. A lone code reads back as its own character
/// unless it is a right-to-left letter, whose sources are asked about
/// directly. A code that draws nothing alone drops out of that reading.
///
/// A code whose /ToUnicode gives a character past U+FFFF (U+1F600, or a
/// math letter such as U+1D44E) reads back as the two halves of its UTF-16
/// pair, which PDFium looks no glyph up by, on every platform. Its halves
/// go into `unverified` with their box, so dictionaries that part there get
/// different ids, but they leave the mapping established: unicode-math and
/// emoji fonts set such characters through the program's own cmap, and a
/// rebuilt face has no glyph for them.
///
/// Costs a text page of 65,536 characters in lines of 256 per font (about
/// 0.1 s natively for a whole Latin TrueType program, 10 ms for a subset or
/// a simple font) and as much again for a font with right-to-left letters,
/// once per font per document (`seen`).
pub(super) unsafe fn reach(lib: &Lib, document: FPDF_DOCUMENT, font: FPDF_FONT) -> Reach {
    let none = answer(lib, font, UNMAPPED);
    let mut answers = HashMap::new();
    let mut maps = |unicode: u32| {
        let drawn = answers
            .entry(unicode)
            .or_insert_with(|| answer(lib, font, unicode));
        *drawn != none
    };
    let decomposed: Vec<u32> = DECOMPOSED
        .iter()
        .cloned()
        .flatten()
        .filter(|&unicode| maps(unicode))
        .collect();
    // Fetch map errors only when we already know a second reading is
    // needed. If the first reading itself turns up an RTL letter, read
    // every code individually as we lack the evidence to skip any page.
    let need_second_pass = !decomposed.is_empty();
    let scan = with_blank_document(lib, |blank| {
        let blocks: Vec<Range<c_uint>> = ALL_CODES
            .step_by(BLOCK as usize)
            .map(|first| first..first + BLOCK)
            .collect();
        read_codes(
            lib,
            blank,
            document,
            font,
            &blocks,
            need_second_pass,
            |_| false,
        )
    })
    .flatten();
    let Some(rows) = scan else {
        return Reach {
            beyond: Vec::new(),
            unverified: None,
            established: false,
            answers: HashMap::new(),
        };
    };
    let rtl = need_second_pass
        || rows
            .iter()
            .flat_map(|row| &row.reads)
            .any(|read| right_to_left(read.unicode) && maps(read.unicode));
    // None when a font with right-to-left letters could not be read again.
    let alone = if rtl {
        with_blank_document(lib, |blank| {
            let mut alone = Vec::new();
            for (n, group) in rows.chunks(BLOCKS_PER_PAGE).enumerate() {
                let first = (n * LINES_PER_PAGE) as c_uint;
                if need_second_pass
                    && already_verified(lib, blank, document, font, first, group, &mut maps)
                {
                    continue;
                }
                let page: Vec<_> = (first..first + LINES_PER_PAGE as c_uint)
                    .map(|code| code..code + 1)
                    .collect();
                let lines = read_codes(lib, blank, document, font, &page, false, |unicode| {
                    !right_to_left(unicode) && !maps(unicode)
                })?;
                alone.extend(lines.into_iter().flat_map(|line| line.reads));
            }
            Some(alone)
        })
        .flatten()
    } else {
        Some(Vec::new())
    };
    let line: Vec<_> = rows.into_iter().flat_map(|row| row.reads).collect();
    let read_alone = alone.is_some();
    let alone = alone.unwrap_or_default();
    let in_probe = |unicode: u32| PROBE.iter().any(|range| range.contains(&unicode));
    let mut beyond: Vec<u32> = line
        .iter()
        .chain(&alone)
        .filter(|read| !surrogate(read.unicode) && !in_probe(read.unicode))
        .map(|read| read.unicode)
        .chain(decomposed)
        .collect();
    let mut unverified: Option<Fnv> = None;
    let mut unmapped_any = false;
    // The line is read as it is set unless the font has right-to-left
    // letters; then only each code alone is.
    let as_set = if rtl { &alone } else { &line };
    for read in as_set {
        if let Some(extent) = read.extent {
            unmapped_any |= !surrogate(read.unicode);
            let hash = unverified.get_or_insert_with(Fnv::new);
            hash.int(read.unicode as i32);
            extent.iter().for_each(|&edge| hash.int(edge));
        }
    }
    beyond.sort_unstable();
    beyond.dedup();
    Reach {
        beyond,
        answers,
        established: read_alone && !unmapped_any,
        unverified: unverified.map(|hash| hash.0),
    }
}

/// Read the mapped characters of each block in source order. Only a
/// surrogate or a failed round trip on the individual reading needs a box.
/// Measure those here, while their text page is still open.
unsafe fn read_codes(
    lib: &Lib,
    blank: FPDF_DOCUMENT,
    document: FPDF_DOCUMENT,
    font: FPDF_FONT,
    blocks: &[Range<c_uint>],
    include_map_errors: bool,
    mut unmapped: impl FnMut(u32) -> bool,
) -> Option<Vec<Line>> {
    let page = lib.FPDFPage_New(blank, 0, 612.0, 792.0);
    if page.is_null() {
        return None;
    }
    let mut objects = HashMap::with_capacity(blocks.len());
    let mut codes = Vec::new();
    for (line, block) in blocks.iter().enumerate() {
        codes.clear();
        codes.extend(block.clone());
        let object = probe::insert_codes(
            lib,
            document,
            page,
            font,
            SIZE,
            TOP - LINE_GAP * line as c_double,
            &codes,
        );
        if object.is_null() {
            lib.FPDF_ClosePage(page);
            return None;
        }
        objects.insert(object, line);
    }
    let text = TextPage {
        lib,
        handle: lib.FPDFText_LoadPage(page),
    };
    let mut reads: Option<Vec<Line>> = None;
    if !text.handle.is_null() {
        let mut lines: Vec<Line> = blocks.iter().map(|_| Line::default()).collect();
        probe::read_units(
            lib,
            &text,
            include_map_errors,
            |i, object, unicode, error| {
                let Some(&line) = objects.get(&object) else {
                    return;
                };
                let row = &mut lines[line];
                let input = blocks[line].start + row.units as c_uint;
                row.units += 1;
                if error {
                    if unicode == input {
                        row.unassigned += 1;
                    }
                    return;
                }
                if !printable_unit(unicode) {
                    return;
                }
                let extent =
                    (surrogate(unicode) || unmapped(unicode)).then(|| read_extent(lib, &text, i));
                row.reads.push(Read { unicode, extent });
            },
        );
        reads = Some(lines);
    }
    drop(text);
    lib.FPDF_ClosePage(page);
    reads
}

unsafe fn read_extent(lib: &Lib, text: &TextPage, i: i32) -> [i32; 4] {
    let (mut x, mut y) = (0.0, 0.0);
    lib.FPDFText_GetCharOrigin(text.handle, i, &mut x, &mut y);
    // Not FPDFText_GetCharBox: pdfium-render 0.9.4's wasm bridge
    // hands it its four out-pointers in the wrong order.
    let mut r = FS_RECTF {
        left: 0.0,
        top: 0.0,
        right: 0.0,
        bottom: 0.0,
    };
    lib.FPDFText_GetLooseCharBox(text.handle, i, &mut r);
    let from = |edge: f32, origin: c_double| ((f64::from(edge) - origin) * 100.0).round() as i32;
    [
        from(r.left, x),
        from(r.bottom, y),
        from(r.right, x),
        from(r.top, y),
    ]
}

fn surrogate(unicode: u32) -> bool {
    (0xd800..0xe000).contains(&unicode)
}

/// Ignore controls and the two noncharacters. Keep UTF-16 halves here:
/// they have no glyph of their own but contribute to the unverified hash.
fn printable_unit(unicode: u32) -> bool {
    unicode >= 0x20 && !(0x7f..0xa0).contains(&unicode) && unicode < 0xfffe
}

/// Hebrew, Arabic, Syriac, Thaana, NKo and their neighbours to U+08FF, and
/// the presentation forms: letters a text page lays out right to left.
fn right_to_left(unicode: u32) -> bool {
    (0x590..=0x8ff).contains(&unicode) || (0xfb1d..=0xfefe).contains(&unicode)
}
