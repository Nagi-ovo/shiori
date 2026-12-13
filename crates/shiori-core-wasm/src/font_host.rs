//! Synchronous calls into the worker's PDFium module. wasm-bindgen lends
//! each slice to JS as a typed view for the duration of that call.

use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "{
        measureCharacter(
            text: number, index: number, origin: Float32Array, box: Float32Array,
            matrix: Float32Array, info: Uint32Array
        ): number;
        characterWidth(object: number, font: number, unicode: number, out: Float32Array): boolean;
        glyphInfo(font: number, unicode: number, size: number, out: Float64Array): number;
        glyphSegments(glyph: number, first: number, out: Float32Array): void;
        mappedUnicode(text: number, index: number): number;
        textObject(text: number, index: number): number;
        insertCodes(document: number, page: number, font: number, size: number, y: number, codes: Uint32Array): number;
        fontDataSize(font: number): number;
        loadFont(document: number, program: Uint8Array, fontType: number, cid: number): number;
    }")]
    pub type FontHost;

    #[wasm_bindgen(method, js_name = measureCharacter)]
    fn measure(
        this: &FontHost,
        text: usize,
        index: i32,
        origin: &mut [f32],
        bounds: &mut [f32],
        matrix: &mut [f32],
        info: &mut [u32],
    ) -> f32;

    #[wasm_bindgen(method, js_name = characterWidth)]
    fn width(this: &FontHost, object: usize, font: usize, unicode: u32, out: &mut [f32]) -> bool;

    #[wasm_bindgen(method, js_name = glyphInfo)]
    fn glyph_info(this: &FontHost, font: usize, unicode: u32, size: f32, out: &mut [f64]) -> usize;

    #[wasm_bindgen(method, js_name = glyphSegments)]
    fn segments(this: &FontHost, glyph: usize, first: i32, out: &mut [f32]);

    #[wasm_bindgen(method, js_name = textObject)]
    fn object(this: &FontHost, text: usize, index: i32) -> usize;

    #[wasm_bindgen(method, js_name = mappedUnicode)]
    fn unicode(this: &FontHost, text: usize, index: i32) -> u32;

    #[wasm_bindgen(method, js_name = insertCodes)]
    fn insert(
        this: &FontHost,
        document: usize,
        page: usize,
        font: usize,
        size: f32,
        y: f64,
        codes: &[u32],
    ) -> usize;

    #[wasm_bindgen(method, js_name = fontDataSize)]
    fn data_size(this: &FontHost, font: usize) -> usize;

    #[wasm_bindgen(method, js_name = loadFont)]
    fn load_program(
        this: &FontHost,
        document: usize,
        program: &[u8],
        font_type: i32,
        cid: i32,
    ) -> usize;
}

impl shiori_core::WasmFontHost for FontHost {
    fn measure_character(
        &self,
        text: usize,
        index: i32,
        origin: &mut [f32; 2],
        bounds: &mut [f32; 4],
        matrix: &mut [f32; 6],
        info: &mut [u32; 6],
    ) -> f32 {
        self.measure(text, index, origin, bounds, matrix, info)
    }

    fn character_width(&self, object: usize, font: usize, unicode: u32) -> Option<f32> {
        let mut width = [0.0];
        self.width(object, font, unicode, &mut width)
            .then_some(width[0])
    }

    fn glyph(&self, font: usize, unicode: u32, size: f32) -> (f32, usize, i32) {
        // A double holds both the float advance and any signed segment count.
        let mut info = [0.0; 2];
        let path = self.glyph_info(font, unicode, size, &mut info);
        (info[0] as f32, path, info[1] as i32)
    }

    fn glyph_segments(&self, glyph: usize, first: i32, out: &mut [[f32; 4]]) {
        self.segments(glyph, first, out.as_flattened_mut());
    }

    fn mapped_character(&self, text: usize, index: i32) -> Option<(u32, usize)> {
        // Zero also covers U+0000, a control which never enters a font ID.
        let unicode = self.unicode(text, index);
        (unicode != 0).then(|| (unicode, self.object(text, index)))
    }

    fn insert_codes(
        &self,
        document: usize,
        page: usize,
        font: usize,
        size: f32,
        y: f64,
        codes: &[u32],
    ) -> usize {
        self.insert(document, page, font, size, y, codes)
    }

    fn font_data_size(&self, font: usize) -> usize {
        self.data_size(font)
    }

    fn load_font(&self, document: usize, program: &[u8], font_type: i32, cid: i32) -> usize {
        self.load_program(document, program, font_type, cid)
    }
}
