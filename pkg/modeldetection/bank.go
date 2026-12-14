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
	"strings"
	"sync"
	"sync/atomic"

	lmfpd "github.com/Ikaleio/dubias/sdk/go"
	"github.com/QuantumNous/new-api/common"
)

// ReferenceRevision is the upstream commit of the embedded fallback bank.
const ReferenceRevision = "dbd87fdc57e20a7f4409e54f24009154968ee680"

// referenceDirEnv lets an operator override the embedded bank with a directory
// containing unified_bank.json, shared_detector.bin and manifest.json.
const referenceDirEnv = "MODEL_DETECTION_REFERENCE_DIR"

// defaultReferenceDir is the optional persistent reference directory inside a deployment.
const defaultReferenceDir = "/data/model-detection-reference"

var referenceFileNames = []string{"unified_bank.json", "shared_detector.bin"}

type referenceManifest struct {
	Revision string            `json:"revision"`
	Files    map[string]string `json:"files"`
}

//go:embed data/*.gz
var assets embed.FS

type referenceSnapshot struct {
	detector *lmfpd.Detector
	revision string
}

var loadedReference atomic.Pointer[referenceSnapshot]

// Revision returns the revision of the reference bank currently loaded in memory.
func Revision() string {
	if snapshot := loadedReference.Load(); snapshot != nil {
		return snapshot.revision
	}
	return ReferenceRevision
}

var initialLoad = sync.OnceValues(func() (*lmfpd.Detector, error) {
	detector, revision, err := loadReference()
	if err != nil {
		return nil, err
	}
	loadedReference.Store(&referenceSnapshot{detector: detector, revision: revision})
	return detector, nil
})

func Load() (*lmfpd.Detector, error) {
	if snapshot := loadedReference.Load(); snapshot != nil {
		return snapshot.detector, nil
	}
	return initialLoad()
}

// Reload replaces the loaded reference bank with the currently configured one.
func Reload() (string, error) {
	detector, revision, err := loadReference()
	if err != nil {
		return "", err
	}
	loadedReference.Store(&referenceSnapshot{detector: detector, revision: revision})
	return revision, nil
}

func loadReference() (*lmfpd.Detector, string, error) {
	dir := referenceDir()
	if dir == "" {
		detector, err := load(assets)
		return detector, ReferenceRevision, err
	}
	return loadReferenceDir(dir)
}

func referenceDir() string {
	dir := strings.TrimSpace(os.Getenv(referenceDirEnv))
	if dir == "" {
		dir = defaultReferenceDir
	}
	if stat, err := os.Stat(dir); err == nil && stat.IsDir() {
		return dir
	}
	return ""
}

func load(source fs.FS) (*lmfpd.Detector, error) {
	dir, err := os.MkdirTemp("", "rainbow-model-detection-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	for name, hash := range map[string]string{
		"unified_bank.json":   "b0b76b0c7b192b7e8a3fea3becb1245fd321e0f2c7c5e90215a7861d90690845",
		"shared_detector.bin": "0dd5c242c23eeda1b936e200faaf665e54fca95e2787065127c005e6dd346236",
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

func loadReferenceDir(dir string) (*lmfpd.Detector, string, error) {
	manifest, err := verifyReferenceDir(dir)
	if err != nil {
		return nil, "", err
	}
	tempDir, err := os.MkdirTemp("", "rainbow-model-detection-")
	if err != nil {
		return nil, "", err
	}
	defer os.RemoveAll(tempDir)
	for _, name := range referenceFileNames {
		source, err := os.Open(filepath.Join(dir, name))
		if err != nil {
			return nil, "", fmt.Errorf("invalid detector asset %s: %w", name, err)
		}
		err = copyVerifiedAsset(source, filepath.Join(tempDir, name), manifest.Files[name])
		_ = source.Close()
		if err != nil {
			return nil, "", fmt.Errorf("invalid detector asset %s: %w", name, err)
		}
	}
	detector, err := lmfpd.Load(context.Background(), lmfpd.LoadOptions{Sources: []string{tempDir}})
	if err != nil {
		return nil, "", err
	}
	return detector, manifest.Revision, nil
}

func verifyReferenceDir(dir string) (referenceManifest, error) {
	var manifest referenceManifest
	body, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return manifest, fmt.Errorf("read reference manifest: %w", err)
	}
	if err := common.Unmarshal(body, &manifest); err != nil {
		return manifest, fmt.Errorf("parse reference manifest: %w", err)
	}
	manifest.Revision = strings.TrimSpace(manifest.Revision)
	if manifest.Revision == "" {
		return manifest, fmt.Errorf("reference manifest missing revision")
	}
	for _, name := range referenceFileNames {
		expected := strings.ToLower(strings.TrimSpace(manifest.Files[name]))
		if len(expected) != sha256.Size*2 {
			return manifest, fmt.Errorf("reference manifest missing digest for %s", name)
		}
		manifest.Files[name] = expected
		file, err := os.Open(filepath.Join(dir, name))
		if err != nil {
			return manifest, fmt.Errorf("invalid detector asset %s: %w", name, err)
		}
		hash := sha256.New()
		written, copyErr := io.Copy(hash, io.LimitReader(file, maxAssetBytes+1))
		_ = file.Close()
		if copyErr != nil {
			return manifest, fmt.Errorf("invalid detector asset %s: %w", name, copyErr)
		}
		if written > maxAssetBytes || fmt.Sprintf("%x", hash.Sum(nil)) != expected {
			return manifest, fmt.Errorf("invalid detector asset %s: reference checksum mismatch", name)
		}
	}
	return manifest, nil
}

func unpack(archive io.Reader, path, expected string) error {
	reader, err := gzip.NewReader(archive)
	if err != nil {
		return err
	}
	defer reader.Close()
	return copyVerifiedAsset(reader, path, expected)
}

const maxAssetBytes = 32 << 20

func copyVerifiedAsset(reader io.Reader, path, expected string) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	hash := sha256.New()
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
