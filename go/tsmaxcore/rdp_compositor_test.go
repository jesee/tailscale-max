package tsmaxcore

import (
	"image"
	"testing"
)

func TestRdpGFXCompositorLifecycleAndTransparency(t *testing.T) {
	var emittedW, emittedH int
	var emittedRect image.Rectangle
	var emittedPixels []byte

	comp := newRdpGFXCompositor(func(w, h int, rect image.Rectangle, packed []byte) {
		emittedW = w
		emittedH = h
		emittedRect = rect
		emittedPixels = append([]byte(nil), packed...)
	})

	comp.ResetGraphics(10, 8)
	comp.CreateSurface(1, 10, 8)
	comp.MapSurfaceToOutput(1, 0, 0)

	// Fill entire surface with blue (R=0, G=0, B=255, A=255).
	comp.SolidFill(1, [4]byte{0, 0, 255, 255}, []image.Rectangle{image.Rect(0, 0, 10, 8)})
	comp.StartFrame(1)
	comp.EndFrame(1)

	if emittedW != 10 || emittedH != 8 {
		t.Fatalf("expected output 10x8, got %dx%d", emittedW, emittedH)
	}
	if emittedRect != image.Rect(0, 0, 10, 8) {
		t.Fatalf("expected dirty rect (0,0)-(10,8), got %v", emittedRect)
	}

	// Draw 2x1 bitmap where pixel (0,0) has alpha=0 (must keep blue) and (1,0) is red opaque.
	bmp := []byte{
		255, 255, 0, 0, // alpha == 0 -> preserve existing blue
		255, 0, 0, 255, // alpha == 255 -> write red
	}
	comp.Bitmap(1, image.Rect(2, 3, 4, 4), bmp)
	comp.StartFrame(2)
	comp.EndFrame(2)

	if emittedRect != image.Rect(2, 3, 4, 4) {
		t.Fatalf("expected dirty rect (2,3)-(4,4), got %v", emittedRect)
	}
	if len(emittedPixels) != 8 {
		t.Fatalf("expected 8 packed bytes, got %d", len(emittedPixels))
	}
	// Pixel 0 must remain blue (0,0,255,255).
	if emittedPixels[0] != 0 || emittedPixels[1] != 0 || emittedPixels[2] != 255 || emittedPixels[3] != 255 {
		t.Fatalf("alpha=0 pixel was not preserved: %v", emittedPixels[:4])
	}
	// Pixel 1 must be red (255,0,0,255).
	if emittedPixels[4] != 255 || emittedPixels[5] != 0 || emittedPixels[6] != 0 || emittedPixels[7] != 255 {
		t.Fatalf("opaque pixel mismatch: %v", emittedPixels[4:8])
	}
}

func TestRdpGFXCompositorOverlapCacheAndGlyphReflow(t *testing.T) {
	var emittedRect image.Rectangle
	var emittedPixels []byte

	comp := newRdpGFXCompositor(func(_, _ int, rect image.Rectangle, packed []byte) {
		emittedRect = rect
		emittedPixels = append([]byte(nil), packed...)
	})

	comp.ResetGraphics(8, 8)
	comp.CreateSurface(2, 8, 8)
	comp.MapSurfaceToOutput(2, 0, 0)

	// Clear to black, then put distinct green pixel at (1,0) and copy self-overlapping 2x1 -> (2,0).
	comp.SolidFill(2, [4]byte{0, 0, 0, 255}, []image.Rectangle{image.Rect(0, 0, 8, 8)})
	comp.SolidFill(2, [4]byte{0, 255, 0, 255}, []image.Rectangle{image.Rect(1, 0, 2, 1)})
	comp.SurfaceToSurface(2, 2, image.Rect(1, 0, 3, 1), []image.Point{image.Pt(2, 0)})
	comp.StartFrame(1)
	comp.EndFrame(1)

	// At (2,0), pixel should be green; at (3,0), pixel should be black (not clobbered).
	off2 := (0*8 + 2) * 4
	off3 := (0*8 + 3) * 4
	if emittedPixels[off2+1] != 255 {
		t.Fatalf("expected green at (2,0), got %v", emittedPixels[off2:off2+4])
	}
	if emittedPixels[off3+1] != 0 {
		t.Fatalf("expected black at (3,0) after self-overlap copy, got %v", emittedPixels[off3:off3+4])
	}

	// Cache round-trip and eviction.
	comp.SurfaceToCache(2, image.Rect(2, 0, 3, 1), 7)
	comp.CacheToSurface(7, 2, []image.Point{image.Pt(5, 5)})
	comp.EvictCache(7)
	comp.StartFrame(2)
	comp.EndFrame(2)
	if emittedRect != image.Rect(5, 5, 6, 6) || emittedPixels[1] != 255 {
		t.Fatalf("cache round-trip failed: rect=%v px=%v", emittedRect, emittedPixels)
	}

	// Glyph store 4x1 and reflow into 2x2.
	comp.SolidFill(2, [4]byte{10, 20, 30, 255}, []image.Rectangle{image.Rect(0, 2, 1, 3)})
	comp.SolidFill(2, [4]byte{40, 50, 60, 255}, []image.Rectangle{image.Rect(1, 2, 2, 3)})
	comp.SolidFill(2, [4]byte{70, 80, 90, 255}, []image.Rectangle{image.Rect(2, 2, 3, 3)})
	comp.SolidFill(2, [4]byte{100, 110, 120, 255}, []image.Rectangle{image.Rect(3, 2, 4, 3)})
	comp.StartFrame(3)
	comp.EndFrame(3)

	comp.StoreGlyph(9, 2, image.Rect(0, 2, 4, 3))
	comp.DrawGlyph(9, 2, image.Rect(4, 4, 6, 6))
	comp.StartFrame(4)
	comp.EndFrame(4)
	// Row 1 col 0 (pixel index 2) must be (70,80,90,255).
	if emittedRect != image.Rect(4, 4, 6, 6) {
		t.Fatalf("expected glyph rect (4,4)-(6,6), got %v", emittedRect)
	}
	if emittedPixels[8] != 70 || emittedPixels[9] != 80 || emittedPixels[10] != 90 || emittedPixels[11] != 255 {
		t.Fatalf("glyph reflow pixel 2 mismatch: %v", emittedPixels[8:12])
	}
}
