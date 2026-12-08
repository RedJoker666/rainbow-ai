package artwork

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"image"
	"image/color/palette"
	"image/draw"
	"image/gif"
	"image/png"
	"io"
	"math"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/html"
)

const (
	animationFrames = 20
	animationSize   = 256
	AnimationMax    = 2 << 20
)

var ErrNoMotion = errors.New("no visible SVG animation")

type motionTrack struct {
	kind     string
	duration float64
	repeat   bool
	values   [][]float64
}

type motionElement struct {
	tag   xml.StartElement
	track *motionTrack
}

type animationDocument struct {
	tokens   []any
	tracks   []*motionTrack
	duration float64
}

// RenderAnimation accepts declarative transform animations, samples them as static
// SVG in the existing sandbox, and encodes the frames as a bounded raster GIF.
func RenderAnimation(ctx context.Context, text string) ([]byte, error) {
	doc, err := readAnimation(text)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	frames := gif.GIF{LoopCount: 0}
	delay := max(1, int(math.Round(doc.duration*100/animationFrames)))
	var first []byte
	changed := false
	bounds := image.Rect(0, 0, animationSize, animationSize)
	for i := range animationFrames {
		if ctx.Err() != nil {
			return nil, ErrRaster
		}
		svg, err := doc.frame(doc.duration * float64(i) / animationFrames)
		if err != nil {
			return nil, err
		}
		pngData, err := Render(ctx, svg)
		if err != nil {
			return nil, err
		}
		if i == 0 {
			first = pngData
		} else if !bytes.Equal(first, pngData) {
			changed = true
		}
		source, err := png.Decode(bytes.NewReader(pngData))
		if err != nil {
			return nil, ErrRaster
		}
		scaled := image.NewRGBA(bounds)
		for y := range animationSize {
			for x := range animationSize {
				scaled.Set(x, y, source.At(x*2, y*2))
			}
		}
		frame := image.NewPaletted(bounds, palette.Plan9)
		draw.Draw(frame, bounds, scaled, image.Point{}, draw.Src)
		frames.Image = append(frames.Image, frame)
		frames.Delay = append(frames.Delay, delay)
	}
	if !changed {
		return nil, ErrNoMotion
	}
	var output pngOutput
	if err := gif.EncodeAll(&output, &frames); err != nil || output.Len() > AnimationMax {
		return nil, ErrRaster
	}
	return output.Bytes(), nil
}

func readAnimation(text string) (animationDocument, error) {
	var doc animationDocument
	text = strings.TrimSpace(text)
	if len(text) > InputLimit {
		return doc, invalidSVG("svg_input_limit")
	}
	if strings.HasPrefix(text, "```") {
		_, body, found := strings.Cut(text, "\n")
		content, closed := strings.CutSuffix(strings.TrimSpace(body), "```")
		if !found || !closed {
			return doc, invalidSVG("svg_code_fence")
		}
		text = strings.TrimSpace(content)
	}
	// Tokenize the wrapper rather than interpreting it. Text and HTML outside SVG
	// never reach the renderer, even when the reply contains scripts or styles.
	var err error
	text, err = extractAnimationSVG(text)
	if err != nil {
		return doc, err
	}
	decoder := xml.NewDecoder(strings.NewReader(text))
	var stack []*motionElement
	nodes := 0
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return doc, invalidSVG("svg_xml_syntax")
		}
		switch node := token.(type) {
		case xml.StartElement:
			nodes++
			if node.Name.Space != svgNS && node.Name.Space != "" {
				return doc, invalidSVG("svg_namespace")
			}
			if nodes > 384 || len(stack) >= 16 || len(node.Attr) > 32 {
				return doc, invalidSVG("svg_structure_limit")
			}
			switch node.Name.Local {
			case "style":
				return doc, invalidSVG("svg_embedded_style")
			case "script", "foreignObject":
				return doc, invalidSVG("svg_active_content")
			}
			if len(stack) > 0 && (node.Name.Local == "title" || node.Name.Local == "desc") {
				for {
					part, err := decoder.Token()
					if err != nil {
						return doc, ErrInvalidSVG
					}
					if _, ok := part.(xml.CharData); !ok {
						if part != (xml.EndElement{Name: node.Name}) {
							return doc, ErrInvalidSVG
						}
						break
					}
				}
				continue
			}
			if node.Name.Local == "animateTransform" {
				if len(stack) < 2 || len(doc.tracks) >= 24 {
					return doc, invalidSVG("svg_motion_placement_or_limit")
				}
				parent := stack[len(stack)-1]
				switch parent.tag.Name.Local {
				case "g", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path":
				default:
					return doc, ErrInvalidSVG
				}
				if parent.track != nil {
					return doc, invalidSVG("svg_multiple_motion_tracks")
				}
				track, valid := parseMotion(node.Attr)
				if !valid {
					return doc, invalidSVG("svg_motion_options")
				}
				for _, attr := range parent.tag.Attr {
					if attr.Name.Local == "transform" && attr.Name.Space != "" {
						return doc, ErrInvalidSVG
					}
				}
				end, err := decoder.Token()
				if err != nil || end != (xml.EndElement{Name: node.Name}) {
					return doc, ErrInvalidSVG
				}
				parent.track = &track
				doc.tracks = append(doc.tracks, &track)
				doc.duration = max(doc.duration, track.duration)
				continue
			}
			tag := node.Copy()
			if len(stack) == 0 {
				if tag.Name.Local != "svg" || len(doc.tokens) != 0 || !normalizeAnimationCanvas(&tag) {
					return doc, invalidSVG("svg_viewport")
				}
			}
			tag.Name.Space = ""
			item := &motionElement{tag: tag}
			stack = append(stack, item)
			doc.tokens = append(doc.tokens, item)
		case xml.EndElement:
			if len(stack) == 0 {
				return doc, ErrInvalidSVG
			}
			stack = stack[:len(stack)-1]
			doc.tokens = append(doc.tokens, xml.EndElement{Name: xml.Name{Local: node.Name.Local}})
		case xml.CharData:
			if strings.TrimSpace(string(node)) != "" {
				return doc, ErrInvalidSVG
			}
		case xml.Comment:
		default:
			return doc, ErrInvalidSVG
		}
	}
	if _, err := doc.frame(0); err != nil {
		return doc, err
	}
	if len(doc.tracks) == 0 {
		return doc, ErrNoMotion
	}
	return doc, nil
}

func extractAnimationSVG(text string) (string, error) {
	tokens := html.NewTokenizer(strings.NewReader(text))
	var offset, start, end int
	inside := false
	for {
		kind := tokens.Next()
		startOfToken := offset
		offset += len(tokens.Raw())
		switch kind {
		case html.StartTagToken, html.SelfClosingTagToken, html.EndTagToken:
			name, _ := tokens.TagName()
			if string(name) != "svg" {
				continue
			}
			if kind == html.StartTagToken && !inside && end == 0 {
				start, inside = startOfToken, true
			} else if kind == html.EndTagToken && inside {
				end, inside = offset, false
			} else if kind == html.StartTagToken || kind == html.SelfClosingTagToken && (inside || end != 0) {
				return "", invalidSVG("svg_multiple_roots")
			} else {
				return "", invalidSVG("svg_wrapper")
			}
		case html.ErrorToken:
			if tokens.Err() != io.EOF || inside || end == 0 {
				return "", invalidSVG("svg_wrapper")
			}
			return text[start:end], nil
		}
	}
}

func parseMotion(attrs []xml.Attr) (motionTrack, bool) {
	var track motionTrack
	fields := make(map[string]string, len(attrs))
	for _, attr := range attrs {
		if _, exists := fields[attr.Name.Local]; exists || attr.Name.Space != "" {
			return track, false
		}
		switch attr.Name.Local {
		case "attributeName", "type", "dur", "repeatCount", "values", "from", "to", "calcMode":
		default:
			return track, false
		}
		fields[attr.Name.Local] = attr.Value
	}
	track.kind = fields["type"]
	value, milliseconds := strings.CutSuffix(fields["dur"], "ms")
	if !milliseconds {
		var seconds bool
		value, seconds = strings.CutSuffix(value, "s")
		if !seconds {
			return track, false
		}
	}
	duration, err := strconv.ParseFloat(value, 64)
	if milliseconds {
		duration /= 1000
	}
	repeat := fields["repeatCount"]
	if err != nil || !(duration >= 0.5 && duration <= 12) || fields["attributeName"] != "transform" ||
		(repeat != "" && repeat != "1" && repeat != "indefinite") || (fields["calcMode"] != "" && fields["calcMode"] != "linear") {
		return track, false
	}
	track.duration = duration
	track.repeat = repeat == "indefinite"
	raw := strings.Split(fields["values"], ";")
	if fields["values"] == "" {
		raw = []string{fields["from"], fields["to"]}
	} else if fields["from"] != "" || fields["to"] != "" {
		return track, false
	}
	if len(raw) < 2 || len(raw) > 16 {
		return track, false
	}
	for _, value := range raw {
		fields := strings.Fields(strings.ReplaceAll(value, ",", " "))
		size := len(fields)
		switch track.kind {
		case "translate", "scale":
			if size < 1 || size > 2 {
				return track, false
			}
		case "rotate":
			if size != 1 && size != 3 {
				return track, false
			}
		default:
			return track, false
		}
		if len(track.values) > 0 && size != len(track.values[0]) {
			return track, false
		}
		params := make([]float64, size)
		for i, field := range fields {
			n, err := strconv.ParseFloat(field, 64)
			if err != nil || !(math.Abs(n) <= 4096) || track.kind == "scale" && (n < 0 || n > 12) {
				return track, false
			}
			params[i] = n
		}
		track.values = append(track.values, params)
	}
	return track, true
}

func (doc animationDocument) frame(seconds float64) (string, error) {
	var output strings.Builder
	encoder := xml.NewEncoder(&output)
	for _, value := range doc.tokens {
		var token xml.Token
		switch node := value.(type) {
		case *motionElement:
			tag := node.tag.Copy()
			if node.track != nil {
				track := node.track
				// Validate the static transform before appending the generated one.
				elapsed := min(seconds, track.duration)
				if track.repeat {
					elapsed = math.Mod(seconds, track.duration)
				}
				fraction := elapsed / track.duration * float64(len(track.values)-1)
				step := min(int(fraction), len(track.values)-2)
				ratio := fraction - float64(step)
				params := make([]string, len(track.values[step]))
				for i, from := range track.values[step] {
					params[i] = strconv.FormatFloat(from+(track.values[step+1][i]-from)*ratio, 'f', 4, 64)
				}
				motion := fmt.Sprintf("%s(%s)", track.kind, strings.Join(params, " "))
				found := false
				for i, attr := range tag.Attr {
					if attr.Name.Local == "transform" && attr.Name.Space == "" {
						tag.Attr[i].Value = attr.Value + " " + motion
						found = true
						break
					}
				}
				if !found {
					tag.Attr = append(tag.Attr, xml.Attr{Name: xml.Name{Local: "transform"}, Value: motion})
				}
			}
			token = tag
		case xml.EndElement:
			token = node
		}
		if err := encoder.EncodeToken(token); err != nil {
			return "", ErrInvalidSVG
		}
	}
	if encoder.Flush() != nil {
		return "", ErrInvalidSVG
	}
	return Validate(output.String())
}
