package controller

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"image"
	"image/gif"
	"image/png"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/modeldetection/artwork"
	"golang.org/x/net/html"
)

const featuredCoverLimit = 512 << 10

var drawingFence = regexp.MustCompile("(?is)```(?:html|svg)?[ \\t]*\\r?\\n?(.*?)```")

// Keep the original markup (including script contents) but never publish a
// model's preamble or postscript. A closing tag inside script text is not EOF.
func featuredMarkup(reply string) string {
	if len(reply) > detectionTextLimit || !utf8.ValidString(reply) || strings.ContainsRune(reply, 0) {
		return ""
	}
	if match := drawingFence.FindStringSubmatch(reply); match != nil {
		reply = match[1]
	}
	z := html.NewTokenizer(strings.NewReader(reply))
	root, start, end, depth := "", -1, 0, 0
	content := false
	for {
		kind := z.Next()
		begin := end
		end += len(z.Raw())
		switch kind {
		case html.ErrorToken:
			return ""
		case html.DoctypeToken:
			if root == "" && strings.EqualFold(strings.TrimSpace(string(z.Text())), "html") {
				start = begin
			}
		case html.TextToken:
			if len(bytes.TrimSpace(z.Raw())) != 0 {
				if root == "" {
					start = -1
				} else {
					content = true
				}
			}
		case html.StartTagToken, html.SelfClosingTagToken:
			name, _ := z.TagName()
			tag := string(name)
			if root == "" {
				if kind != html.StartTagToken || (tag != "html" && tag != "svg") {
					start = -1
					continue
				}
				root = tag
				if start < 0 || root == "svg" {
					start = begin
				}
			}
			if tag == root && kind == html.StartTagToken {
				depth++
			} else if tag != "head" && tag != "body" {
				content = true
			}
		case html.EndTagToken:
			name, _ := z.TagName()
			if root != "" && string(name) == root {
				depth--
				if depth == 0 && content {
					return reply[start:end]
				}
				if depth == 0 {
					return ""
				}
			}
		}
	}
}

// The same check is used for history hints, preview and the locked publish
// read. Never infer a site poll from a missing token binding or a user's role.
func featuredCandidate(round model.ModelDetectionRound, raster []byte, actorID int, now int64) (model.FeaturedArtwork, error) {
	var item model.FeaturedArtwork
	if round.Kind != model.DetectionDrawing || round.Execution != model.DetectionCompleted || !round.HasArtwork ||
		round.Failure != "" || round.CreatedAt < now-model.ModelDetectionArtworkRetentionDays*86400 ||
		round.TargetGroup != model.FeaturedArtworkGroup || strings.TrimSpace(round.TargetModel) == "" {
		return item, model.ErrFeaturedForbidden
	}
	var snapshot detectionSnapshot
	if round.Snapshot != "" && common.UnmarshalJsonStr(string(round.Snapshot), &snapshot) != nil {
		return item, model.ErrFeaturedForbidden
	}
	if snapshot.Version < 2 {
		snapshot.Source = ""
	}
	item = model.FeaturedArtwork{
		RoundID: round.ID, OwnerID: round.OwnerID, Source: snapshot.Source, TargetGroup: round.TargetGroup,
		TargetModel: round.TargetModel, Title: strings.TrimSpace(snapshot.PresetTitle),
	}
	if !item.CanPublish(actorID) {
		return model.FeaturedArtwork{}, model.ErrFeaturedForbidden
	}
	if item.Title == "" {
		item.Title = item.TargetModel
	}
	if utf8.RuneCountInString(item.Title) > 80 {
		item.Title = strings.TrimSpace(string([]rune(item.Title)[:80]))
	}
	switch round.Result {
	case "html":
		item.Format = "html"
		item.HTML = model.LongText(featuredMarkup(snapshot.Reply))
		if item.HTML == "" {
			return model.FeaturedArtwork{}, model.ErrFeaturedForbidden
		}
	case "rendered":
		if len(raster) == 0 || len(raster) > artwork.PNGMax {
			return model.FeaturedArtwork{}, model.ErrFeaturedForbidden
		}
		cfg, format, err := image.DecodeConfig(bytes.NewReader(raster))
		if err != nil || (format != "png" && format != "gif") || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > artwork.Size || cfg.Height > artwork.Size {
			return model.FeaturedArtwork{}, model.ErrFeaturedForbidden
		}
		item.Format, item.Image = format, raster
	default:
		return model.FeaturedArtwork{}, model.ErrFeaturedForbidden
	}
	return item, nil
}

// Bind confirmation to the exact source, attribution and extracted bytes, not
// to the preset version (many different works may use the same preset).
func featuredContentVersion(item model.FeaturedArtwork) string {
	meta, _ := common.Marshal([]any{item.RoundID, item.OwnerID, item.Source, item.TargetGroup, item.TargetModel, item.Format, item.Title})
	h := sha256.New()
	h.Write(meta)
	h.Write([]byte(item.HTML))
	h.Write(item.Image)
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}

// Canvas captures are optional. Never serve a submitted file verbatim; legacy
// images instead get their first frame from the trusted renderer's output.
func featuredCover(item model.FeaturedArtwork, capture string) ([]byte, error) {
	var frame image.Image
	var err error
	switch item.Format {
	case "html":
		if capture == "" {
			return nil, nil
		}
		if len(capture) > base64.StdEncoding.EncodedLen(featuredCoverLimit) {
			return nil, model.ErrFeaturedInvalid
		}
		raw, err := base64.StdEncoding.Strict().DecodeString(capture)
		if err != nil || len(raw) > featuredCoverLimit || http.DetectContentType(raw) != "image/png" {
			return nil, model.ErrFeaturedInvalid
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(raw))
		if err != nil || cfg.Width > 960 || cfg.Height > 540 {
			return nil, model.ErrFeaturedInvalid
		}
		frame, err = png.Decode(bytes.NewReader(raw))
		if err != nil {
			return nil, model.ErrFeaturedInvalid
		}
	case "png", "gif":
		if capture != "" {
			return nil, model.ErrFeaturedInvalid
		}
		if item.Format == "gif" {
			frame, err = gif.Decode(bytes.NewReader(item.Image))
		} else {
			frame, err = png.Decode(bytes.NewReader(item.Image))
		}
		if err != nil {
			return nil, model.ErrFeaturedForbidden
		}
	default:
		return nil, model.ErrFeaturedInvalid
	}
	var cover bytes.Buffer
	if err := png.Encode(&cover, frame); err != nil || cover.Len() > artwork.PNGMax {
		return nil, model.ErrFeaturedInvalid
	}
	return cover.Bytes(), nil
}
