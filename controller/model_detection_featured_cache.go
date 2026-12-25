package controller

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image/gif"
	"image/png"
	"net/http"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/cachex"
	"github.com/QuantumNous/new-api/pkg/modeldetection/artwork"
	"github.com/go-redis/redis/v8"
)

const (
	featuredListCacheTTL       = 5 * time.Minute
	featuredResourceCacheTTL   = 30 * time.Minute
	featuredListCacheMaxBytes  = 16 << 20
	featuredContentCacheMax    = 4 << 20
	featuredListCacheMaxItems  = 16_384
	featuredListCacheNamespace = "featured:v2"
)

var featuredCacheTimeout = 50 * time.Millisecond

type featuredListCachePayload struct {
	Items     []featuredCard `json:"items"`
	DefaultID string         `json:"default_id"`
	Revision  int64          `json:"revision"`
}

type featuredContentCachePayload struct {
	Format  string `json:"format"`
	Content string `json:"content"`
}

func featuredCacheKey(kind string, key string) string {
	return cachex.Namespace(featuredListCacheNamespace).FullKey(kind + ":" + key)
}

func featuredCacheAvailable() bool {
	return common.RedisEnabled && common.RDB != nil
}

func featuredCacheContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, featuredCacheTimeout)
}

func readFeaturedListCache(
	ctx context.Context,
	revision int64,
) ([]featuredCard, string, bool, bool) {
	if !featuredCacheAvailable() {
		return nil, "", false, false
	}
	cacheCtx, cancel := featuredCacheContext(ctx)
	defer cancel()
	raw, err := common.RDB.Get(
		cacheCtx,
		featuredCacheKey("list", strconv.FormatInt(revision, 10)),
	).Result()
	if errors.Is(err, redis.Nil) {
		return nil, "", false, true
	}
	if err != nil || len(raw) > featuredListCacheMaxBytes {
		return nil, "", false, false
	}
	var payload featuredListCachePayload
	if common.UnmarshalJsonStr(raw, &payload) != nil ||
		!validFeaturedListCache(payload, revision) {
		return nil, "", false, true
	}
	return payload.Items, payload.DefaultID, true, true
}

func validFeaturedListCache(payload featuredListCachePayload, revision int64) bool {
	if payload.Revision != revision ||
		payload.Items == nil ||
		len(payload.Items) > featuredListCacheMaxItems {
		return false
	}
	ids := make(map[string]struct{}, len(payload.Items))
	for _, item := range payload.Items {
		if !validDetectionID(item.ID) ||
			item.Title == "" ||
			item.Model == "" ||
			item.Group == "" ||
			(item.Format != "html" && item.Format != "png" && item.Format != "gif") {
			return false
		}
		if _, exists := ids[item.ID]; exists {
			return false
		}
		ids[item.ID] = struct{}{}
	}
	if len(payload.Items) == 0 {
		return payload.DefaultID == ""
	}
	_, exists := ids[payload.DefaultID]
	return exists
}

func storeFeaturedListCache(
	ctx context.Context,
	items []featuredCard,
	defaultID string,
	revision int64,
) {
	if !featuredCacheAvailable() {
		return
	}
	payload := featuredListCachePayload{
		Items:     items,
		DefaultID: defaultID,
		Revision:  revision,
	}
	raw, err := common.Marshal(payload)
	if err != nil || len(raw) > featuredListCacheMaxBytes {
		return
	}
	cacheCtx, cancel := featuredCacheContext(ctx)
	defer cancel()
	_ = common.RDB.Set(
		cacheCtx,
		featuredCacheKey("list", strconv.FormatInt(revision, 10)),
		raw,
		featuredListCacheTTL,
	).Err()
}

func readFeaturedResourceCache(
	ctx context.Context,
	kind string,
	id string,
	maxBytes int,
) (string, bool, bool) {
	if !featuredCacheAvailable() {
		return "", false, false
	}
	cacheCtx, cancel := featuredCacheContext(ctx)
	defer cancel()
	raw, err := common.RDB.Get(
		cacheCtx,
		featuredCacheKey(kind, id),
	).Result()
	if errors.Is(err, redis.Nil) {
		return "", false, true
	}
	if err != nil {
		return "", false, false
	}
	if len(raw) > maxBytes {
		return "", false, true
	}
	return raw, true, true
}

func storeFeaturedResourceCache(
	ctx context.Context,
	kind string,
	id string,
	value string,
) {
	if !featuredCacheAvailable() {
		return
	}
	cacheCtx, cancel := featuredCacheContext(ctx)
	defer cancel()
	_ = common.RDB.Set(
		cacheCtx,
		featuredCacheKey(kind, id),
		value,
		featuredResourceCacheTTL,
	).Err()
}

func validFeaturedCoverCache(raw []byte) bool {
	if len(raw) == 0 || len(raw) > artwork.PNGMax ||
		http.DetectContentType(raw) != "image/png" {
		return false
	}
	image, err := png.DecodeConfig(bytes.NewReader(raw))
	if err != nil || image.Width < 1 || image.Height < 1 ||
		image.Width > 960 || image.Height > 540 {
		return false
	}
	_, err = png.Decode(bytes.NewReader(raw))
	return err == nil
}

func validFeaturedContentCache(
	payload featuredContentCachePayload,
	format string,
) bool {
	if payload.Format != format {
		return false
	}
	switch format {
	case "html":
		return payload.Content != "" &&
			len(payload.Content) <= featuredContentCacheMax &&
			utf8.ValidString(payload.Content) &&
			!bytes.ContainsRune([]byte(payload.Content), 0)
	case "png", "gif":
		if len(payload.Content) > base64.StdEncoding.EncodedLen(artwork.PNGMax) {
			return false
		}
		raw, err := base64.StdEncoding.Strict().DecodeString(payload.Content)
		if err != nil || len(raw) == 0 || len(raw) > artwork.PNGMax {
			return false
		}
		if format == "png" {
			config, err := png.DecodeConfig(bytes.NewReader(raw))
			if err != nil || config.Width < 1 || config.Height < 1 ||
				config.Width > artwork.Size || config.Height > artwork.Size {
				return false
			}
			_, err = png.Decode(bytes.NewReader(raw))
			return err == nil
		}
		config, err := gif.DecodeConfig(bytes.NewReader(raw))
		if err != nil || config.Width < 1 || config.Height < 1 ||
			config.Width > artwork.Size || config.Height > artwork.Size {
			return false
		}
		_, err = gif.DecodeAll(bytes.NewReader(raw))
		return err == nil
	default:
		return false
	}
}

type featuredArtworkMedia struct {
	Format  string
	Content string
	Cover   []byte
}

func loadFeaturedArtworkMedia(
	ctx context.Context,
	id string,
	cover bool,
	visible model.FeaturedArtwork,
) (featuredArtworkMedia, error) {
	if !featuredCacheAvailable() {
		return loadFeaturedArtworkMediaFromDatabase(ctx, id, cover)
	}
	if cover {
		if !visible.HasCover {
			return featuredArtworkMedia{}, model.ErrFeaturedForbidden
		}
		raw, hit, writable := readFeaturedResourceCache(
			ctx,
			"cover",
			id,
			artwork.PNGMax,
		)
		if hit && validFeaturedCoverCache([]byte(raw)) {
			return featuredArtworkMedia{Cover: []byte(raw)}, nil
		}
		item, err := model.GetFeaturedArtwork(ctx, id, true)
		if err != nil {
			return featuredArtworkMedia{}, err
		}
		if len(item.Cover) == 0 {
			return featuredArtworkMedia{}, model.ErrFeaturedForbidden
		}
		if writable && validFeaturedCoverCache(item.Cover) {
			storeFeaturedResourceCache(ctx, "cover", id, string(item.Cover))
		}
		return featuredArtworkMedia{Cover: item.Cover}, nil
	}

	raw, hit, writable := readFeaturedResourceCache(
		ctx,
		"content",
		id,
		featuredContentCacheMax,
	)
	if hit {
		var payload featuredContentCachePayload
		if common.UnmarshalJsonStr(raw, &payload) == nil &&
			validFeaturedContentCache(payload, visible.Format) {
			return featuredArtworkMedia{
				Format:  payload.Format,
				Content: payload.Content,
			}, nil
		}
	}
	item, err := model.GetFeaturedArtwork(ctx, id, false)
	if err != nil {
		return featuredArtworkMedia{}, err
	}
	media := featuredArtworkMedia{
		Format:  item.Format,
		Content: featuredContent(item),
	}
	payload := featuredContentCachePayload{
		Format:  media.Format,
		Content: media.Content,
	}
	if writable && validFeaturedContentCache(payload, visible.Format) {
		encoded, err := common.Marshal(payload)
		if err == nil && len(encoded) <= featuredContentCacheMax {
			storeFeaturedResourceCache(ctx, "content", id, string(encoded))
		}
	}
	return media, nil
}

func loadFeaturedArtworkMediaFromDatabase(
	ctx context.Context,
	id string,
	cover bool,
) (featuredArtworkMedia, error) {
	item, err := model.GetFeaturedArtwork(ctx, id, cover)
	if err != nil {
		return featuredArtworkMedia{}, err
	}
	if cover {
		if len(item.Cover) == 0 {
			return featuredArtworkMedia{}, model.ErrFeaturedForbidden
		}
		return featuredArtworkMedia{Cover: item.Cover}, nil
	}
	return featuredArtworkMedia{
		Format:  item.Format,
		Content: featuredContent(item),
	}, nil
}
