package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/router"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestDashboardDocumentTitle(t *testing.T) {
	originalName := common.SystemName
	t.Cleanup(func() { common.SystemName = originalName })
	page := indexPage
	if len(page) == 0 {
		// Go-only CI embeds a placeholder instead of building the frontend.
		var err error
		page, err = os.ReadFile("web/index.html")
		require.NoError(t, err)
	}
	engine := gin.New()
	router.SetWebRouter(engine, router.WebAssets{BuildFS: buildFS, IndexPage: page}, func(c *gin.Context) { c.Next() })
	request := func(path string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		engine.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		return response
	}

	t.Run("configured title is present before JavaScript on home and deep links", func(t *testing.T) {
		common.SystemName = "Rainbow AI"
		for _, path := range []string{"/", "/?source=reload", "/channels"} {
			t.Run(path, func(t *testing.T) {
				response := request(path)
				require.Equal(t, http.StatusOK, response.Code)
				assert.Equal(t, "no-cache", response.Header().Get("Cache-Control"))
				assert.Contains(t, response.Body.String(), "<title data-system-title>Rainbow AI</title>")
			})
		}
		response := request("/index.html")
		assert.Equal(t, http.StatusMovedPermanently, response.Code)
		assert.Equal(t, "./", response.Header().Get("Location"))
	})

	t.Run("the next response escapes a changed system name", func(t *testing.T) {
		common.SystemName = `Ops & Co </title><script>alert(1)</script>`
		response := request("/channels")
		require.Equal(t, http.StatusOK, response.Code)
		assert.Contains(t, response.Body.String(), "<title data-system-title>Ops &amp; Co &lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;</title>")
		assert.NotContains(t, response.Body.String(), "<script>alert(1)</script>")
	})

	t.Run("blank names preserve the built-in title", func(t *testing.T) {
		common.SystemName = " \t "
		response := request("/")
		require.Equal(t, http.StatusOK, response.Code)
		assert.Contains(t, response.Body.String(), "<title data-system-title>New API</title>")
	})
}
