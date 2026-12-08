package artwork

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"image/png"
	"sync"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

// The locked Rust crate in renderer/ builds this WASI module. Each invocation
// receives stdin and stdout only, with no filesystem, sockets or host env.
//
//go:embed renderer.wasm
var rendererModule []byte

var ErrRaster = errors.New("artwork rasterization failed")

var sandbox = sync.OnceValues(func() (struct {
	runtime wazero.Runtime
	module  wazero.CompiledModule
}, error) {
	var renderer struct {
		runtime wazero.Runtime
		module  wazero.CompiledModule
	}
	ctx := context.Background()
	r := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().WithMemoryLimitPages(512).WithCloseOnContextDone(true))
	if _, err := wasi_snapshot_preview1.Instantiate(ctx, r); err != nil {
		_ = r.Close(ctx)
		return renderer, err
	}
	compiled, err := r.CompileModule(ctx, rendererModule)
	if err != nil {
		_ = r.Close(ctx)
		return renderer, err
	}
	renderer.runtime, renderer.module = r, compiled
	return renderer, nil
})

// Render validates before entering the sandbox and verifies both the encoding and
// dimensions of the bytes emitted by the guest.
func Render(ctx context.Context, text string) ([]byte, error) {
	svg, err := Validate(text)
	if err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, ErrRaster
	}
	guest, err := sandbox()
	if err != nil {
		return nil, ErrRaster
	}
	// The per-artwork execution budget starts after compiling the trusted module.
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var output pngOutput
	module, err := guest.runtime.InstantiateModule(ctx, guest.module, wazero.NewModuleConfig().WithName("").WithStdin(bytes.NewBufferString(svg)).WithStdout(&output))
	if err != nil {
		return nil, ErrRaster
	}
	defer module.Close(context.Background())
	dimensions, err := png.DecodeConfig(bytes.NewReader(output.Bytes()))
	if err != nil || dimensions.Width != Size || dimensions.Height != Size {
		return nil, ErrRaster
	}
	if _, err := png.Decode(bytes.NewReader(output.Bytes())); err != nil {
		return nil, ErrRaster
	}
	return output.Bytes(), nil
}

type pngOutput struct{ bytes.Buffer }

func (b *pngOutput) Write(input []byte) (int, error) {
	if len(input) > PNGMax-b.Len() {
		return 0, ErrRaster
	}
	return b.Buffer.Write(input)
}
