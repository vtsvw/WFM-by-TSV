package main

import (
	"bytes"
	_ "embed"
	"encoding/binary"
	"fmt"
	"strings"
	"sync"
)

//go:embed assets/DejaVuSans.ttf
var dejaVu []byte

var (
	fontOnce sync.Once
	fontCmap map[rune]uint16
	fontErr  error
)

func cyrPDF(lines []string) ([]byte, error) {
	fontOnce.Do(func() { fontCmap, fontErr = parseCmap(dejaVu) })
	if fontErr != nil {
		return nil, fontErr
	}
	if len(lines) == 0 {
		lines = []string{"Нет данных"}
	}
	const perPage = 42
	var pages [][]string
	for i := 0; i < len(lines); i += perPage {
		j := i + perPage
		if j > len(lines) {
			j = len(lines)
		}
		pages = append(pages, lines[i:j])
	}

	// objects: 1 catalog, 2 pages, then for each page: page + content, then font objs, tounicode, fontfile
	type obj struct{ body string }
	objs := []obj{{}, {}} // 1, 2 filled later

	pageKids := make([]string, 0, len(pages))
	for _, chunk := range pages {
		content := pageStream(chunk, fontCmap)
		contentID := len(objs) + 2 // will set after append page
		objs = append(objs, obj{}) // page placeholder
		pageID := len(objs)
		objs = append(objs, obj{body: fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", len(content), content)})
		contentID = len(objs)
		objs[pageID-1].body = fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents %d 0 R /Resources << /Font << /F1  %d 0 R >> >> >>", contentID, 0)
		pageKids = append(pageKids, fmt.Sprintf("%d 0 R", pageID))
	}
	fontObj := len(objs) + 1
	for i := range pages {
		pageID := 3 + i*2
		objs[pageID-1].body = strings.Replace(objs[pageID-1].body, "/F1  0 0 R", fmt.Sprintf("/F1 %d 0 R", fontObj), 1)
	}

	toUnicode := toUnicodeCMap(fontCmap)
	fontFileID := fontObj + 3
	descID := fontObj + 2
	cidID := fontObj + 1
	uniID := fontObj + 4

	objs = append(objs, obj{body: fmt.Sprintf("<< /Type /Font /Subtype /Type0 /BaseFont /DejaVuSans /Encoding /Identity-H /DescendantFonts [%d 0 R] /ToUnicode %d 0 R >>", cidID, uniID)})
	objs = append(objs, obj{body: fmt.Sprintf("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /DejaVuSans /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor %d 0 R /DW 600 /CIDToGIDMap /Identity >>", descID)})
	objs = append(objs, obj{body: fmt.Sprintf("<< /Type /FontDescriptor /FontName /DejaVuSans /Flags 32 /FontBBox [-1000 -400 2000 1100] /ItalicAngle 0 /Ascent 900 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 %d 0 R >>", fontFileID)})
	objs = append(objs, obj{body: fmt.Sprintf("<< /Length %d /Length1 %d >>\nstream\n", len(dejaVu), len(dejaVu))})
	fontStream := objs[len(objs)-1].body
	objs[len(objs)-1].body = fontStream // placeholder, raw appended later
	objs = append(objs, obj{body: fmt.Sprintf("<< /Length %d >>\nstream\n%sendstream", len(toUnicode), toUnicode)})

	kids := strings.Join(pageKids, " ")
	objs[0].body = "<< /Type /Catalog /Pages 2 0 R >>"
	objs[1].body = fmt.Sprintf("<< /Type /Pages /Count %d /Kids [%s] >>", len(pages), kids)

	var buf bytes.Buffer
	buf.WriteString("%PDF-1.4\n")
	offs := make([]int, len(objs)+1)
	for i, o := range objs {
		offs[i+1] = buf.Len()
		fmt.Fprintf(&buf, "%d 0 obj\n", i+1)
		if i+1 == fontFileID {
			fmt.Fprintf(&buf, "<< /Length %d /Length1 %d >>\nstream\n", len(dejaVu), len(dejaVu))
			buf.Write(dejaVu)
			buf.WriteString("\nendstream\nendobj\n")
			continue
		}
		buf.WriteString(o.body)
		buf.WriteString("\nendobj\n")
	}
	xref := buf.Len()
	fmt.Fprintf(&buf, "xref\n0 %d\n0000000000 65535 f \n", len(objs)+1)
	for i := 1; i <= len(objs); i++ {
		fmt.Fprintf(&buf, "%010d 00000 n \n", offs[i])
	}
	fmt.Fprintf(&buf, "trailer << /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(objs)+1, xref)
	return buf.Bytes(), nil
}

func pageStream(lines []string, cmap map[rune]uint16) string {
	var b strings.Builder
	b.WriteString("BT\n/F1 12 Tf\n40 800 Td\n16 TL\n")
	for i, line := range lines {
		if i > 0 {
			b.WriteString("T*\n")
		}
		b.WriteString("<")
		for _, r := range line {
			gid := cmap[r]
			if gid == 0 {
				gid = cmap[' ']
			}
			fmt.Fprintf(&b, "%04X", gid)
		}
		b.WriteString("> Tj\n")
	}
	b.WriteString("ET\n")
	return b.String()
}

func toUnicodeCMap(cmap map[rune]uint16) string {
	var b strings.Builder
	b.WriteString("/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n")
	b.WriteString("/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n")
	b.WriteString("/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n")
	b.WriteString("1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n")
	type pair struct {
		gid uint16
		r   rune
	}
	var pairs []pair
	for r, gid := range cmap {
		if gid == 0 || r > 0xFFFF {
			continue
		}
		pairs = append(pairs, pair{gid, r})
	}
	for i := 0; i < len(pairs); i += 100 {
		j := i + 100
		if j > len(pairs) {
			j = len(pairs)
		}
		fmt.Fprintf(&b, "%d beginbfchar\n", j-i)
		for _, p := range pairs[i:j] {
			fmt.Fprintf(&b, "<%04X> <%04X>\n", p.gid, uint16(p.r))
		}
		b.WriteString("endbfchar\n")
	}
	b.WriteString("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n")
	return b.String()
}

func parseCmap(data []byte) (map[rune]uint16, error) {
	if len(data) < 12 {
		return nil, fmt.Errorf("ttf short")
	}
	num := int(binary.BigEndian.Uint16(data[4:6]))
	var cmapOff uint32
	for i := 0; i < num; i++ {
		rec := 12 + i*16
		if rec+16 > len(data) {
			break
		}
		tag := string(data[rec : rec+4])
		off := binary.BigEndian.Uint32(data[rec+8 : rec+12])
		if tag == "cmap" {
			cmapOff = off
		}
	}
	if cmapOff == 0 || int(cmapOff)+4 > len(data) {
		return nil, fmt.Errorf("cmap missing")
	}
	base := int(cmapOff)
	nsub := int(binary.BigEndian.Uint16(data[base+2 : base+4]))
	type sub struct {
		platform, encoding int
		off                int
	}
	var subs []sub
	for i := 0; i < nsub; i++ {
		p := base + 4 + i*8
		if p+8 > len(data) {
			break
		}
		subs = append(subs, sub{
			platform: int(binary.BigEndian.Uint16(data[p : p+2])),
			encoding: int(binary.BigEndian.Uint16(data[p+2 : p+4])),
			off:      base + int(binary.BigEndian.Uint32(data[p+4:p+8])),
		})
	}
	order := []sub{}
	for _, want := range [][2]int{{3, 10}, {0, 4}, {3, 1}, {0, 3}} {
		for _, s := range subs {
			if s.platform == want[0] && s.encoding == want[1] {
				order = append(order, s)
			}
		}
	}
	order = append(order, subs...)
	out := map[rune]uint16{}
	for _, s := range order {
		if s.off+2 > len(data) {
			continue
		}
		format := binary.BigEndian.Uint16(data[s.off : s.off+2])
		if format == 12 {
			if err := cmap12(data, s.off, out); err == nil && len(out) > 100 {
				return out, nil
			}
		}
		if format == 4 {
			if err := cmap4(data, s.off, out); err == nil && len(out) > 100 {
				return out, nil
			}
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("cmap empty")
	}
	return out, nil
}

func cmap12(data []byte, off int, out map[rune]uint16) error {
	if off+16 > len(data) {
		return fmt.Errorf("cmap12")
	}
	n := binary.BigEndian.Uint32(data[off+12 : off+16])
	p := off + 16
	for i := uint32(0); i < n; i++ {
		if p+12 > len(data) {
			break
		}
		start := binary.BigEndian.Uint32(data[p : p+4])
		end := binary.BigEndian.Uint32(data[p+4 : p+8])
		g := binary.BigEndian.Uint32(data[p+8 : p+12])
		p += 12
		if end-start > 20000 {
			continue
		}
		for c := start; c <= end; c++ {
			out[rune(c)] = uint16(g + (c - start))
		}
	}
	return nil
}

func cmap4(data []byte, off int, out map[rune]uint16) error {
	if off+14 > len(data) {
		return fmt.Errorf("cmap4")
	}
	segX2 := int(binary.BigEndian.Uint16(data[off+6 : off+8]))
	seg := segX2 / 2
	p := off + 14
	if p+seg*8+2 > len(data) {
		return fmt.Errorf("cmap4 short")
	}
	end := make([]uint16, seg)
	start := make([]uint16, seg)
	delta := make([]int16, seg)
	roff := make([]uint16, seg)
	for i := 0; i < seg; i++ {
		end[i] = binary.BigEndian.Uint16(data[p+i*2 : p+i*2+2])
	}
	p += seg*2 + 2
	for i := 0; i < seg; i++ {
		start[i] = binary.BigEndian.Uint16(data[p+i*2 : p+i*2+2])
	}
	p += seg * 2
	for i := 0; i < seg; i++ {
		delta[i] = int16(binary.BigEndian.Uint16(data[p+i*2 : p+i*2+2]))
	}
	p += seg * 2
	roStart := p
	for i := 0; i < seg; i++ {
		roff[i] = binary.BigEndian.Uint16(data[p+i*2 : p+i*2+2])
	}
	for i := 0; i < seg; i++ {
		for c := start[i]; c <= end[i] && c != 0xFFFF; c++ {
			var gid uint16
			if roff[i] == 0 {
				gid = uint16(int(delta[i]) + int(c))
			} else {
				idx := roStart + i*2 + int(roff[i]) + 2*int(c-start[i])
				if idx+2 > len(data) {
					continue
				}
				gid = binary.BigEndian.Uint16(data[idx : idx+2])
				if gid != 0 {
					gid = uint16(int(gid) + int(delta[i]))
				}
			}
			out[rune(c)] = gid
		}
	}
	return nil
}
