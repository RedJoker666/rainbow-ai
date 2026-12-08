package modeldetection

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
	"io/fs"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestUnpackChecksBoundedAssetAndDigest(t *testing.T) {
	data := []byte("verified detector data")
	hash := sha256.Sum256(data)
	var compressed bytes.Buffer
	writer := gzip.NewWriter(&compressed)
	_, err := writer.Write(data)
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	path := t.TempDir() + "/asset"
	require.NoError(t, unpack(bytes.NewReader(compressed.Bytes()), path, fmt.Sprintf("%x", hash)))
	assert.Error(t, unpack(bytes.NewReader(compressed.Bytes()), t.TempDir()+"/bad-hash", "wrong"))
	assert.Error(t, unpack(bytes.NewReader([]byte("corrupt")), t.TempDir()+"/corrupt", fmt.Sprintf("%x", hash)))
}

func TestLoadFailsClosedWhenPinnedAssetsAreMissing(t *testing.T) {
	detector, err := load(fs.FS(emptyAssets{}))
	assert.Nil(t, detector)
	assert.Error(t, err)
}

type emptyAssets struct{}

func (emptyAssets) Open(string) (fs.File, error) { return nil, fs.ErrNotExist }
