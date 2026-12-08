// Package modeldetection loads Rainbow AI's pinned, offline Dubias reference bank.
package modeldetection

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"embed"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sync"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
)

// ReferenceRevision is the upstream commit of both bundled assets.
const ReferenceRevision = "f5eab0c409da9a8253b311f84d742cb5b993cd48"

//go:embed data/*.gz
var assets embed.FS

var Load = sync.OnceValues(func() (*lmfpd.Detector, error) {
	return load(assets)
})

func load(source fs.FS) (*lmfpd.Detector, error) {
	dir, err := os.MkdirTemp("", "rainbow-model-detection-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	for name, hash := range map[string]string{
		"unified_bank.json":   "3f3c96dad8121ae6d3712f557cdfce074b1278422254f71ca130731f3afafd9d",
		"shared_detector.bin": "2c13360ffcf0aeb7f7bfbd5174a13e372e0c225646324f68020aca78b1372df9",
	} {
		archive, err := source.Open("data/" + name + ".gz")
		if err != nil {
			return nil, err
		}
		err = unpack(archive, filepath.Join(dir, name), hash)
		_ = archive.Close()
		if err != nil {
			return nil, fmt.Errorf("invalid detector asset %s: %w", name, err)
		}
	}
	// A single local directory disables the SDK's URL, cache and refresh paths.
	return lmfpd.Load(context.Background(), lmfpd.LoadOptions{Sources: []string{dir}})
}

func unpack(archive io.Reader, path, expected string) error {
	reader, err := gzip.NewReader(archive)
	if err != nil {
		return err
	}
	defer reader.Close()
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	hash := sha256.New()
	const maxAssetBytes = 32 << 20
	written, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(reader, maxAssetBytes+1))
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if written > maxAssetBytes || fmt.Sprintf("%x", hash.Sum(nil)) != expected {
		return fmt.Errorf("reference checksum mismatch")
	}
	return nil
}
