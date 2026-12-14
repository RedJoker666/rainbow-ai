package modeldetection

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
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

func TestVerifyReferenceDirChecksManifestAndDigests(t *testing.T) {
	dir := t.TempDir()
	bank := []byte("bank")
	detector := []byte("detector")
	require.NoError(t, os.WriteFile(filepath.Join(dir, "unified_bank.json"), bank, 0600))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "shared_detector.bin"), detector, 0600))

	manifest := fmt.Sprintf(`{"revision":"test-rev","files":{"unified_bank.json":"%x","shared_detector.bin":"%x"}}`,
		sha256.Sum256(bank), sha256.Sum256(detector))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(manifest), 0600))

	got, err := verifyReferenceDir(dir)
	require.NoError(t, err)
	assert.Equal(t, "test-rev", got.Revision)
	assert.Equal(t, fmt.Sprintf("%x", sha256.Sum256(bank)), got.Files["unified_bank.json"])

	require.NoError(t, os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(fmt.Sprintf(
		`{"revision":"test-rev","files":{"unified_bank.json":"%x","shared_detector.bin":"%x"}}`,
		sha256.Sum256(bank), sha256.Sum256([]byte("changed")),
	)), 0600))
	_, err = verifyReferenceDir(dir)
	assert.ErrorContains(t, err, "checksum mismatch")

	require.NoError(t, os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(fmt.Sprintf(
		`{"revision":"test-rev","files":{"unified_bank.json":"%x"}}`, sha256.Sum256(bank),
	)), 0600))
	_, err = verifyReferenceDir(dir)
	assert.ErrorContains(t, err, "missing digest")
}

func TestLoadReferenceDirUsesManifestRevision(t *testing.T) {
	dir := t.TempDir()
	digests := map[string]string{}
	for _, name := range referenceFileNames {
		file, err := assets.Open("data/" + name + ".gz")
		require.NoError(t, err)
		reader, err := gzip.NewReader(file)
		require.NoError(t, err)
		body, err := io.ReadAll(reader)
		require.NoError(t, err)
		require.NoError(t, reader.Close())
		require.NoError(t, file.Close())
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), body, 0600))
		digests[name] = fmt.Sprintf("%x", sha256.Sum256(body))
	}
	manifest := fmt.Sprintf(`{"revision":"external-test-rev","files":{"unified_bank.json":"%s","shared_detector.bin":"%s"}}`,
		digests["unified_bank.json"], digests["shared_detector.bin"])
	require.NoError(t, os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(manifest), 0600))

	detector, revision, err := loadReferenceDir(dir)
	require.NoError(t, err)
	assert.NotNil(t, detector)
	assert.Equal(t, "external-test-rev", revision)
}

func TestReferenceDirUsesExistingDirectoryOnly(t *testing.T) {
	dir := t.TempDir()
	t.Setenv(referenceDirEnv, dir)
	assert.Equal(t, dir, referenceDir())

	t.Setenv(referenceDirEnv, filepath.Join(dir, "missing"))
	assert.Equal(t, "", referenceDir())
}

func TestReloadReplacesReferenceRevision(t *testing.T) {
	previous := loadedReference.Load()
	t.Cleanup(func() { loadedReference.Store(previous) })
	loadedReference.Store(nil)

	t.Setenv(referenceDirEnv, writeReferenceFixture(t, "reload-rev-one"))
	detector, err := Load()
	require.NoError(t, err)
	require.NotNil(t, detector)
	require.Equal(t, "reload-rev-one", Revision())

	t.Setenv(referenceDirEnv, writeReferenceFixture(t, "reload-rev-two"))
	revision, err := Reload()
	require.NoError(t, err)
	require.Equal(t, "reload-rev-two", revision)
	require.Equal(t, "reload-rev-two", Revision())

	before := Revision()
	t.Setenv(referenceDirEnv, t.TempDir())
	_, err = Reload()
	require.Error(t, err)
	require.Equal(t, before, Revision())
}

func writeReferenceFixture(t *testing.T, revision string) string {
	t.Helper()
	dir := t.TempDir()
	digests := map[string]string{}
	for _, name := range referenceFileNames {
		file, err := assets.Open("data/" + name + ".gz")
		require.NoError(t, err)
		reader, err := gzip.NewReader(file)
		require.NoError(t, err)
		body, err := io.ReadAll(reader)
		require.NoError(t, err)
		require.NoError(t, reader.Close())
		require.NoError(t, file.Close())
		require.NoError(t, os.WriteFile(filepath.Join(dir, name), body, 0600))
		digests[name] = fmt.Sprintf("%x", sha256.Sum256(body))
	}
	manifest := fmt.Sprintf(`{"revision":"%s","files":{"unified_bank.json":"%s","shared_detector.bin":"%s"}}`,
		revision, digests["unified_bank.json"], digests["shared_detector.bin"])
	require.NoError(t, os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(manifest), 0600))
	return dir
}

type emptyAssets struct{}

func (emptyAssets) Open(string) (fs.File, error) { return nil, fs.ErrNotExist }
