package tsmaxcore

import (
	"image"
	"sync"
)

type rdpGFXSurface struct {
	img    *image.RGBA
	mapped bool
	outX   int
	outY   int
}

func (s *rdpGFXSurface) outputBounds() image.Rectangle {
	if s == nil || s.img == nil {
		return image.Rectangle{}
	}
	b := s.img.Bounds()
	return image.Rect(s.outX, s.outY, s.outX+b.Dx(), s.outY+b.Dy())
}

// rdpGFXCompositor implements gordp.GFXHandler, compositing MS-RDPEGFX surfaces,
// caches, and ClearCodec glyphs onto a single output framebuffer and emitting
// tightly packed RGBA dirty rectangles on EndFrame.
type rdpGFXCompositor struct {
	mu       sync.Mutex
	width    int
	height   int
	output   *image.RGBA
	surfaces map[uint16]*rdpGFXSurface
	cache    map[uint16]*image.RGBA
	glyphs   map[uint16][]byte
	dirty    image.Rectangle
	onFrame  func(width, height int, rect image.Rectangle, packedRGBA []byte)
}

func newRdpGFXCompositor(onFrame func(width, height int, rect image.Rectangle, packedRGBA []byte)) *rdpGFXCompositor {
	return &rdpGFXCompositor{
		surfaces: make(map[uint16]*rdpGFXSurface),
		cache:    make(map[uint16]*image.RGBA),
		glyphs:   make(map[uint16][]byte),
		onFrame:  onFrame,
	}
}

func (c *rdpGFXCompositor) markDirtyLocked(s *rdpGFXSurface, surfaceRect image.Rectangle) {
	if s == nil || !s.mapped || s.img == nil {
		return
	}
	clipped := surfaceRect.Intersect(s.img.Bounds())
	if clipped.Empty() {
		return
	}
	outRect := clipped.Add(image.Pt(s.outX, s.outY))
	if c.dirty.Empty() {
		c.dirty = outRect
	} else {
		c.dirty = c.dirty.Union(outRect)
	}
}

func (c *rdpGFXCompositor) ResetGraphics(width, height int) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if width <= 0 || height <= 0 {
		return
	}
	c.width = width
	c.height = height
	c.output = image.NewRGBA(image.Rect(0, 0, width, height))
	c.surfaces = make(map[uint16]*rdpGFXSurface)
	c.cache = make(map[uint16]*image.RGBA)
	c.glyphs = make(map[uint16][]byte)
	c.dirty = c.output.Bounds()
}

func (c *rdpGFXCompositor) CreateSurface(id uint16, width, height int) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if width <= 0 || height <= 0 || width > 8192 || height > 8192 {
		return
	}
	c.surfaces[id] = &rdpGFXSurface{
		img: image.NewRGBA(image.Rect(0, 0, width, height)),
	}
}

func (c *rdpGFXCompositor) DeleteSurface(id uint16) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.surfaces, id)
}

func (c *rdpGFXCompositor) MapSurfaceToOutput(id uint16, x, y int) {
	c.mu.Lock()
	defer c.mu.Unlock()

	s := c.surfaces[id]
	if s == nil {
		return
	}
	if s.mapped {
		c.markDirtyLocked(s, s.img.Bounds())
	}
	s.mapped = true
	s.outX = x
	s.outY = y
	c.markDirtyLocked(s, s.img.Bounds())
}

func (c *rdpGFXCompositor) StartFrame(_ uint32) {}

func (c *rdpGFXCompositor) EndFrame(_ uint32) {
	c.mu.Lock()
	if c.output == nil || c.dirty.Empty() {
		c.mu.Unlock()
		return
	}
	rect := c.dirty.Intersect(c.output.Bounds())
	c.dirty = image.Rectangle{}
	if rect.Empty() {
		c.mu.Unlock()
		return
	}

	// Composite all mapped surfaces intersecting the dirty rectangle onto output.
	for _, s := range c.surfaces {
		if !s.mapped || s.img == nil {
			continue
		}
		sb := s.outputBounds()
		ov := sb.Intersect(rect)
		if ov.Empty() {
			continue
		}
		srcPt := image.Pt(ov.Min.X-s.outX, ov.Min.Y-s.outY)
		copyRectPixels(c.output, ov, s.img, srcPt)
	}

	w, h := c.width, c.height
	packed := packRGBA(c.output, rect)
	cb := c.onFrame
	c.mu.Unlock()

	if cb != nil && len(packed) > 0 {
		cb(w, h, rect, packed)
	}
}

func (c *rdpGFXCompositor) SolidFill(id uint16, rgba [4]byte, rects []image.Rectangle) {
	c.mu.Lock()
	defer c.mu.Unlock()

	s := c.surfaces[id]
	if s == nil || s.img == nil {
		return
	}
	r, g, b := rgba[0], rgba[1], rgba[2]
	bounds := s.img.Bounds()
	for _, rawRect := range rects {
		rect := rawRect.Intersect(bounds)
		if rect.Empty() {
			continue
		}
		for y := rect.Min.Y; y < rect.Max.Y; y++ {
			rowOff := s.img.PixOffset(rect.Min.X, y)
			for x := rect.Min.X; x < rect.Max.X; x++ {
				off := rowOff + (x-rect.Min.X)*4
				s.img.Pix[off] = r
				s.img.Pix[off+1] = g
				s.img.Pix[off+2] = b
				s.img.Pix[off+3] = 0xFF
			}
		}
		c.markDirtyLocked(s, rect)
	}
}

func (c *rdpGFXCompositor) SurfaceToSurface(src, dst uint16, rect image.Rectangle, points []image.Point) {
	c.mu.Lock()
	defer c.mu.Unlock()

	srcSurf := c.surfaces[src]
	dstSurf := c.surfaces[dst]
	if srcSurf == nil || dstSurf == nil || srcSurf.img == nil || dstSurf.img == nil {
		return
	}
	clippedSrc := rect.Intersect(srcSurf.img.Bounds())
	if clippedSrc.Empty() {
		return
	}
	// Snapshot source pixels when copying within the same surface or safely handle overlap.
	var snap []byte
	srcW := clippedSrc.Dx()
	srcH := clippedSrc.Dy()
	if src == dst {
		snap = packRGBA(srcSurf.img, clippedSrc)
	}
	for _, pt := range points {
		dstRect := image.Rect(pt.X, pt.Y, pt.X+srcW, pt.Y+srcH).Intersect(dstSurf.img.Bounds())
		if dstRect.Empty() {
			continue
		}
		dxOff := dstRect.Min.X - pt.X
		dyOff := dstRect.Min.Y - pt.Y
		if snap != nil {
			for y := 0; y < dstRect.Dy(); y++ {
				dstOff := dstSurf.img.PixOffset(dstRect.Min.X, dstRect.Min.Y+y)
				sOff := ((dyOff + y) * srcW + dxOff) * 4
				copy(dstSurf.img.Pix[dstOff:dstOff+dstRect.Dx()*4], snap[sOff:sOff+dstRect.Dx()*4])
			}
		} else {
			copyRectPixels(dstSurf.img, dstRect, srcSurf.img, image.Pt(clippedSrc.Min.X+dxOff, clippedSrc.Min.Y+dyOff))
		}
		c.markDirtyLocked(dstSurf, dstRect)
	}
}

func (c *rdpGFXCompositor) SurfaceToCache(id uint16, rect image.Rectangle, slot uint16) {
	c.mu.Lock()
	defer c.mu.Unlock()

	s := c.surfaces[id]
	if s == nil || s.img == nil {
		return
	}
	clipped := rect.Intersect(s.img.Bounds())
	if clipped.Empty() {
		return
	}
	cached := image.NewRGBA(image.Rect(0, 0, clipped.Dx(), clipped.Dy()))
	copyRectPixels(cached, cached.Bounds(), s.img, clipped.Min)
	c.cache[slot] = cached
}

func (c *rdpGFXCompositor) CacheToSurface(slot uint16, id uint16, points []image.Point) {
	c.mu.Lock()
	defer c.mu.Unlock()

	cached := c.cache[slot]
	dstSurf := c.surfaces[id]
	if cached == nil || dstSurf == nil || dstSurf.img == nil {
		return
	}
	cw, ch := cached.Bounds().Dx(), cached.Bounds().Dy()
	for _, pt := range points {
		dstRect := image.Rect(pt.X, pt.Y, pt.X+cw, pt.Y+ch).Intersect(dstSurf.img.Bounds())
		if dstRect.Empty() {
			continue
		}
		srcPt := image.Pt(dstRect.Min.X-pt.X, dstRect.Min.Y-pt.Y)
		copyRectPixels(dstSurf.img, dstRect, cached, srcPt)
		c.markDirtyLocked(dstSurf, dstRect)
	}
}

func (c *rdpGFXCompositor) EvictCache(slot uint16) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.cache, slot)
}

func (c *rdpGFXCompositor) Bitmap(id uint16, rect image.Rectangle, rgba []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()

	s := c.surfaces[id]
	if s == nil || s.img == nil {
		return
	}
	rw, rh := rect.Dx(), rect.Dy()
	if rw <= 0 || rh <= 0 || len(rgba) < rw*rh*4 {
		return
	}
	clipped := rect.Intersect(s.img.Bounds())
	if clipped.Empty() {
		return
	}
	// Per casvisor/gordp GFXHandler contract: pixels with alpha == 0 MUST leave
	// existing surface pixels unchanged; opaque pixels write R, G, B, 0xFF.
	for y := clipped.Min.Y; y < clipped.Max.Y; y++ {
		sy := y - rect.Min.Y
		dstRow := s.img.PixOffset(clipped.Min.X, y)
		srcRow := sy * rw * 4
		for x := clipped.Min.X; x < clipped.Max.X; x++ {
			sx := x - rect.Min.X
			sOff := srcRow + sx*4
			if rgba[sOff+3] == 0 {
				continue
			}
			dOff := dstRow + (x-clipped.Min.X)*4
			s.img.Pix[dOff] = rgba[sOff]
			s.img.Pix[dOff+1] = rgba[sOff+1]
			s.img.Pix[dOff+2] = rgba[sOff+2]
			s.img.Pix[dOff+3] = 0xFF
		}
	}
	c.markDirtyLocked(s, clipped)
}

func (c *rdpGFXCompositor) StoreGlyph(index uint16, id uint16, rect image.Rectangle) {
	c.mu.Lock()
	defer c.mu.Unlock()

	s := c.surfaces[id]
	if s == nil || s.img == nil {
		return
	}
	clipped := rect.Intersect(s.img.Bounds())
	if clipped.Empty() {
		return
	}
	c.glyphs[index] = packRGBA(s.img, clipped)
}

func (c *rdpGFXCompositor) DrawGlyph(index uint16, id uint16, rect image.Rectangle) {
	c.mu.Lock()
	defer c.mu.Unlock()

	pixels := c.glyphs[index]
	s := c.surfaces[id]
	if len(pixels) == 0 || s == nil || s.img == nil {
		return
	}
	rw, rh := rect.Dx(), rect.Dy()
	if rw <= 0 || rh <= 0 {
		return
	}
	totalGlyphPixels := len(pixels) / 4
	bounds := s.img.Bounds()
	// Reflow sequential glyph pixels across rect's width (may differ from stored width).
	for y := 0; y < rh; y++ {
		dy := rect.Min.Y + y
		if dy < bounds.Min.Y || dy >= bounds.Max.Y {
			continue
		}
		for x := 0; x < rw; x++ {
			idx := y*rw + x
			if idx >= totalGlyphPixels {
				break
			}
			dx := rect.Min.X + x
			if dx < bounds.Min.X || dx >= bounds.Max.X {
				continue
			}
			sOff := idx * 4
			dOff := s.img.PixOffset(dx, dy)
			s.img.Pix[dOff] = pixels[sOff]
			s.img.Pix[dOff+1] = pixels[sOff+1]
			s.img.Pix[dOff+2] = pixels[sOff+2]
			s.img.Pix[dOff+3] = 0xFF
		}
	}
	c.markDirtyLocked(s, rect)
}

func copyRectPixels(dst *image.RGBA, dstRect image.Rectangle, src *image.RGBA, srcMin image.Point) {
	w := dstRect.Dx()
	h := dstRect.Dy()
	rowBytes := w * 4
	for y := 0; y < h; y++ {
		dOff := dst.PixOffset(dstRect.Min.X, dstRect.Min.Y+y)
		sOff := src.PixOffset(srcMin.X, srcMin.Y+y)
		copy(dst.Pix[dOff:dOff+rowBytes], src.Pix[sOff:sOff+rowBytes])
	}
}

// packRGBA copies rect out of img into a tightly packed w*h*4 RGBA byte slice.
func packRGBA(img *image.RGBA, rect image.Rectangle) []byte {
	if img == nil {
		return nil
	}
	clipped := rect.Intersect(img.Bounds())
	if clipped.Empty() {
		return nil
	}
	w := clipped.Dx()
	h := clipped.Dy()
	rowBytes := w * 4
	out := make([]byte, rowBytes*h)
	for y := 0; y < h; y++ {
		sOff := img.PixOffset(clipped.Min.X, clipped.Min.Y+y)
		dOff := y * rowBytes
		copy(out[dOff:dOff+rowBytes], img.Pix[sOff:sOff+rowBytes])
	}
	return out
}
