/*
 * Regenerate the data in chart-font.ts with FreeType and DejaVu Sans Regular.
 * cc scripts/chart-font-atlas.c $(pkg-config --cflags --libs freetype2) -o /tmp/chart-font-atlas
 * /tmp/chart-font-atlas /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf |
 *   node -e 'process.stdout.write(require("node:zlib").deflateSync(require("node:fs").readFileSync(0)).toString("base64"))' |
 *   fold -w 100
 */
#include <ft2build.h>
#include FT_FREETYPE_H
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
  FT_Library library;
  FT_Face face;
  if (argc != 2 || FT_Init_FreeType(&library) ||
      FT_New_Face(library, argv[1], 0, &face) || FT_Set_Pixel_Sizes(face, 0, 21)) {
    fputs("Expected a readable TrueType font file\n", stderr);
    return EXIT_FAILURE;
  }

  for (int character = 32; character <= 126; character++) {
    if (FT_Load_Char(face, character, FT_LOAD_RENDER | FT_LOAD_TARGET_NORMAL)) {
      return EXIT_FAILURE;
    }
    const FT_GlyphSlot glyph = face->glyph;
    const FT_Bitmap bitmap = glyph->bitmap;
    if (bitmap.width > 255 || bitmap.rows > 255 || bitmap.pitch < (int)bitmap.width ||
        (bitmap.width && bitmap.pixel_mode != FT_PIXEL_MODE_GRAY)) {
      return EXIT_FAILURE;
    }
    const unsigned char metrics[] = {
      glyph->advance.x / 64, glyph->bitmap_left, glyph->bitmap_top, bitmap.width, bitmap.rows
    };
    if (fwrite(metrics, 1, sizeof(metrics), stdout) != sizeof(metrics)) return EXIT_FAILURE;
    for (unsigned int row = 0; row < bitmap.rows; row++) {
      if (fwrite(bitmap.buffer + row * bitmap.pitch, 1, bitmap.width, stdout) != bitmap.width) {
        return EXIT_FAILURE;
      }
    }
  }

  FT_Done_Face(face);
  FT_Done_FreeType(library);
  return fflush(stdout) == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
