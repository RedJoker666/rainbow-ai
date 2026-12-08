package artwork

import (
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const (
	InputLimit = 64 << 10
	Size       = 512
	PNGMax     = 2 << 20
	svgNS      = "http://www.w3.org/2000/svg"
)

var ErrInvalidSVG = errors.New("invalid or unsupported SVG")

// Only pass fixed reason codes. SVG names, attributes and parser errors may contain reply text.
func invalidSVG(reason string) error {
	return fmt.Errorf("%w: %s", ErrInvalidSVG, reason)
}

var (
	numericSVG = regexp.MustCompile(`^[0-9eE+.,% -]+$`)
	identifier = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_-]{0,63}$`)
	colorSVG   = regexp.MustCompile(`^(#[0-9a-fA-F]{3,8}|[A-Za-z]{1,24}|rgba?\([0-9.,% ]{1,60}\))$`)
	pathSVG    = regexp.MustCompile(`^[MmLlHhVvCcSsQqTtAaZz0-9eE+., -]+$`)
	transform  = regexp.MustCompile(`^((matrix|translate|scale|rotate|skewX|skewY)\([0-9eE+., -]{1,96}\)[ ,]*){1,8}$`)
)

var geometry = map[string]string{
	"g": "", "rect": "x y width height rx ry", "circle": "cx cy r", "ellipse": "cx cy rx ry",
	"line": "x1 y1 x2 y2", "polyline": "points", "polygon": "points", "path": "d",
	"defs": "", "linearGradient": "x1 y1 x2 y2", "radialGradient": "cx cy r fx fy fr", "stop": "offset",
	"clipPath": "", "use": "x y",
}

type svgReference struct {
	id   string
	clip bool
}

// Validate accepts a bounded SVG subset with vector shapes, gradients, clipping,
// and reusable local shapes.
// It returns only the trimmed SVG for the isolated renderer.
func Validate(text string) (string, error) {
	text = strings.TrimSpace(text)
	if len(text) > InputLimit {
		return "", ErrInvalidSVG
	}
	if strings.HasPrefix(text, "```svg\n") || strings.HasPrefix(text, "```svg\r\n") {
		_, body, _ := strings.Cut(text, "\n")
		var ok bool
		text, ok = strings.CutSuffix(body, "```")
		if !ok {
			return "", ErrInvalidSVG
		}
		text = strings.TrimSpace(text)
	}
	if !strings.HasPrefix(text, "<svg ") && !strings.HasPrefix(text, "<svg\n") && !strings.HasPrefix(text, "<svg\t") && !strings.HasPrefix(text, "<svg\r") {
		return "", ErrInvalidSVG
	}
	decoder := xml.NewDecoder(strings.NewReader(text))
	var stack []xml.Name
	var references []svgReference
	ids := make(map[string]string)
	root, nodes, shapes := false, 0, 0
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", ErrInvalidSVG
		}
		switch node := token.(type) {
		case xml.StartElement:
			nodes++
			if node.Name.Space != svgNS || len(stack) >= 16 || nodes > 384 || len(node.Attr) > 32 {
				return "", ErrInvalidSVG
			}
			if len(stack) == 0 {
				if root || node.Name.Local != "svg" {
					return "", ErrInvalidSVG
				}
				root = true
			} else {
				parent := stack[len(stack)-1].Local
				_, allowed := geometry[node.Name.Local]
				if !allowed {
					switch node.Name.Local {
					case "style":
						return "", invalidSVG("svg_embedded_style")
					case "script", "foreignObject":
						return "", invalidSVG("svg_active_content")
					case "image":
						return "", invalidSVG("svg_image")
					case "animate", "animateMotion", "set":
						return "", invalidSVG("svg_unsupported_motion")
					case "filter":
						return "", invalidSVG("svg_filter")
					case "mask", "pattern", "marker", "symbol":
						return "", invalidSVG("svg_unsupported_definition")
					case "text", "tspan", "textPath":
						return "", invalidSVG("svg_text")
					default:
						return "", invalidSVG("svg_unsupported_element")
					}
				}
				if !validParent(parent, node.Name.Local) {
					return "", invalidSVG("svg_element_placement")
				}
				if (isSVGShape(node.Name.Local) || node.Name.Local == "use") && (parent == "svg" || parent == "g") {
					shapes++
				}
			}
			seen := make(map[string]bool, len(node.Attr))
			for _, attr := range node.Attr {
				if attr.Name.Space != "" || seen[attr.Name.Local] || !validAttr(node.Name.Local, attr.Name.Local, attr.Value) {
					if attr.Name.Local == "style" {
						return "", invalidSVG("svg_inline_style")
					}
					return "", invalidSVG("svg_unsupported_attribute")
				}
				seen[attr.Name.Local] = true
				switch attr.Name.Local {
				case "id":
					if _, exists := ids[attr.Value]; exists {
						return "", invalidSVG("svg_duplicate_id")
					}
					ids[attr.Value] = node.Name.Local
				case "href":
					references = append(references, svgReference{id: attr.Value[1:]})
				case "clip-path":
					if slices.ContainsFunc(stack, func(ancestor xml.Name) bool { return ancestor.Local == "clipPath" }) {
						return "", invalidSVG("svg_clip_nesting")
					}
					references = append(references, svgReference{id: attr.Value[len("url(#") : len(attr.Value)-1], clip: true})
				}
			}
			if node.Name.Local == "use" && !seen["href"] {
				return "", invalidSVG("svg_missing_reference")
			}
			if node.Name.Local == "svg" && (!seen["xmlns"] || !seen["width"] || !seen["height"]) {
				return "", ErrInvalidSVG
			}
			stack = append(stack, node.Name)
		case xml.EndElement:
			if len(stack) == 0 || stack[len(stack)-1] != node.Name {
				return "", ErrInvalidSVG
			}
			stack = stack[:len(stack)-1]
		case xml.CharData:
			if strings.TrimSpace(string(node)) != "" {
				return "", ErrInvalidSVG
			}
		case xml.Comment:
		default:
			return "", ErrInvalidSVG
		}
	}
	if !root || len(stack) != 0 || shapes == 0 {
		return "", ErrInvalidSVG
	}
	for _, ref := range references {
		target := ids[ref.id]
		if (ref.clip && target != "clipPath") || (!ref.clip && !isSVGShape(target)) {
			return "", invalidSVG("svg_invalid_reference")
		}
	}
	return text, nil
}

// Normalize the viewport for the fixed-size renderer while preserving SVG
// coordinates and the default aspect-ratio fit.
func normalizeAnimationCanvas(root *xml.StartElement) bool {
	attrs := make([]xml.Attr, 0, len(root.Attr)+4)
	seen := make(map[string]bool, len(root.Attr))
	var width, height, viewBox string
	for _, attr := range root.Attr {
		name := attr.Name.Local
		if attr.Name.Space != "" || seen[name] {
			return false
		}
		seen[name] = true
		switch name {
		case "xmlns":
			if attr.Value != svgNS {
				return false
			}
		case "width":
			width = attr.Value
		case "height":
			height = attr.Value
		case "viewBox":
			viewBox = attr.Value
		case "role", "aria-label", "aria-labelledby", "aria-describedby", "aria-hidden", "version":
			// Accessibility and version metadata have no raster representation.
		default:
			attrs = append(attrs, attr)
		}
	}
	if !seen["viewBox"] {
		dimensions := [2]float64{300, 150}
		for i, value := range []string{width, height} {
			value = strings.TrimSpace(value)
			if value == "" || value == "100%" {
				continue
			}
			value, _ = strings.CutSuffix(value, "px")
			size, err := strconv.ParseFloat(value, 64)
			if err != nil || !(size >= 1 && size <= 16384) {
				return false
			}
			dimensions[i] = size
		}
		viewBox = "0 0 " + strconv.FormatFloat(dimensions[0], 'f', -1, 64) + " " + strconv.FormatFloat(dimensions[1], 'f', -1, 64)
	}
	if !validViewBox(viewBox) {
		return false
	}
	for _, pair := range [][2]string{{"xmlns", svgNS}, {"width", strconv.Itoa(Size)}, {"height", strconv.Itoa(Size)}, {"viewBox", viewBox}} {
		attrs = append(attrs, xml.Attr{Name: xml.Name{Local: pair[0]}, Value: pair[1]})
	}
	root.Attr = attrs
	return true
}

func validViewBox(value string) bool {
	if len(value) > 128 {
		return false
	}
	fields := strings.Fields(strings.ReplaceAll(value, ",", " "))
	if len(fields) != 4 {
		return false
	}
	for i, field := range fields {
		n, err := strconv.ParseFloat(field, 64)
		if err != nil || !(n >= -16384 && n <= 16384) || i >= 2 && n < 1 {
			return false
		}
	}
	return true
}

func isSVGShape(element string) bool {
	switch element {
	case "rect", "circle", "ellipse", "line", "polyline", "polygon", "path":
		return true
	default:
		return false
	}
}

func validParent(parent, child string) bool {
	switch parent {
	case "svg", "g":
		return isSVGShape(child) || child == "g" || child == "defs" || child == "use"
	case "defs":
		return isSVGShape(child) || child == "linearGradient" || child == "radialGradient" || child == "clipPath"
	case "linearGradient", "radialGradient":
		return child == "stop"
	case "clipPath":
		return isSVGShape(child)
	default:
		return false
	}
}

func validAttr(element, name, value string) bool {
	switch name {
	case "xmlns":
		return element == "svg" && value == svgNS
	case "viewBox":
		return element == "svg" && validViewBox(value)
	case "width", "height":
		if element == "svg" {
			return value == "512"
		}
	case "id":
		return identifier.MatchString(value)
	case "href":
		id, local := strings.CutPrefix(value, "#")
		return element == "use" && local && identifier.MatchString(id)
	case "clip-path":
		local, ok := strings.CutPrefix(value, "url(#")
		id, closed := strings.CutSuffix(local, ")")
		return (element == "g" || element == "use" || isSVGShape(element)) && ok && closed && identifier.MatchString(id)
	case "clipPathUnits":
		return element == "clipPath" && (value == "userSpaceOnUse" || value == "objectBoundingBox")
	case "fill", "stroke":
		if local, ok := strings.CutPrefix(value, "url(#"); ok {
			id, closed := strings.CutSuffix(local, ")")
			return closed && identifier.MatchString(id)
		}
		return colorSVG.MatchString(value)
	case "stop-color":
		return element == "stop" && colorSVG.MatchString(value)
	case "fill-rule":
		return value == "nonzero" || value == "evenodd"
	case "stroke-linecap":
		return value == "butt" || value == "round" || value == "square"
	case "stroke-linejoin":
		return value == "miter" || value == "round" || value == "bevel"
	case "gradientUnits":
		return value == "userSpaceOnUse" || value == "objectBoundingBox"
	case "transform", "gradientTransform":
		return len(value) <= 768 && transform.MatchString(value)
	case "opacity", "fill-opacity", "stroke-opacity", "stop-opacity", "stroke-width", "stroke-dasharray":
		return len(value) <= 128 && numericSVG.MatchString(value)
	case "d":
		return element == "path" && len(value) <= 8192 && pathSVG.MatchString(value)
	}
	return strings.Contains(" "+geometry[element]+" ", " "+name+" ") && len(value) <= 4096 && numericSVG.MatchString(value)
}
