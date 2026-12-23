package middleware

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
)

const featuredMediaPath = "/api/user/model-detection/featured/"

// SkipGzipForFeaturedMedia prevents the streaming gzip wrapper from emitting a
// trailer after 304 responses. Covers are never compressed; conditional content
// responses keep Vary so a full response can still negotiate compression.
func SkipGzipForFeaturedMedia() gin.HandlerFunc {
	return func(c *gin.Context) {
		path := c.Request.URL.Path
		isCover := strings.HasPrefix(path, featuredMediaPath) &&
			strings.HasSuffix(path, "/cover")
		isConditionalContent := c.Request.Method == http.MethodGet &&
			strings.HasPrefix(path, featuredMediaPath) &&
			strings.HasSuffix(path, "/content") &&
			c.GetHeader("If-None-Match") != ""
		if c.Request.Method != http.MethodGet || (!isCover && !isConditionalContent) {
			c.Next()
			return
		}
		rawAcceptEncoding, hadAcceptEncoding := c.Request.Header["Accept-Encoding"]
		c.Request.Header.Del("Accept-Encoding")
		c.Header("Vary", "Accept-Encoding")
		defer func() {
			if hadAcceptEncoding {
				c.Request.Header["Accept-Encoding"] = rawAcceptEncoding
			} else {
				c.Request.Header.Del("Accept-Encoding")
			}
		}()
		c.Next()
	}
}
