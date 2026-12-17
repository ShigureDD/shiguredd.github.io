---
sidebar_position: 1
description: Go overview covering current releases, support policy, modules, toolchain directives, project layout, testing, linting, routing and cross-compiling.
author: ShigureDD
tags:
  - Go
keywords:
  - go overview
  - golang modules go.mod
  - go 1.27
  - go net/http servemux routing
  - go testing b.Loop
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Go overview

Go is a statically typed, compiled language with garbage collection, built-in concurrency (goroutines and channels) and a small, stable language surface. It produces a single native binary per target platform, which makes it a good fit for HTTP APIs, CLIs, infrastructure tooling and network services. It is a weaker fit when you need a rich GUI toolkit, heavy numeric or data-science work (Python has the ecosystem), or very fine-grained memory control (Rust or C++).

## Current versions

| Release | Released | Status (December 2026) | Notes |
| --- | --- | --- | --- |
| Go 1.27 | 2026-08-19 | Supported (latest) | [Release notes](https://go.dev/doc/go1.27) |
| Go 1.26 | 2026-02-10 | Supported until Go 1.28 ships | [Release notes](https://go.dev/doc/go1.26) |
| Go 1.25 | 2025-08-12 | Unsupported since Go 1.27 shipped | [Release notes](https://go.dev/doc/go1.25) |

Checked against the official docs in December 2026. Patch releases (for example `go1.27.1`) ship regularly; see the [release history](https://go.dev/doc/devel/release) for the newest one.

Release policy:

- A new major release ships roughly every six months (February and August).
- Each major release is supported until there are two newer major releases. In practice the two most recent majors receive security and critical fixes through minor revisions.
- The [Go 1 compatibility promise](https://go.dev/doc/go1compat) means code written for an older Go 1.x release keeps compiling on newer ones.

## Install

Download an installer from [go.dev/dl](https://go.dev/dl/), or use a package manager:

```powershell
winget install GoLang.Go
go version
```

```bash
# macOS
brew install go
# Linux: extract the official tarball into /usr/local/go and add /usr/local/go/bin to PATH
go version
```

`go env GOPATH` shows where downloaded modules and `go install` binaries live (`$GOPATH/bin`, add it to `PATH`).

## Modules: go.mod and go.sum

Every project is a module, defined by a `go.mod` file at its root.

```bash
mkdir hello && cd hello
go mod init example.com/hello
go get github.com/gin-gonic/gin@latest
go mod tidy
go run .
```

A typical `go.mod`:

```text
module example.com/hello

go 1.26.0

toolchain go1.27.1

require github.com/gin-gonic/gin v1.12.0

tool golang.org/x/tools/cmd/stringer
```

- `go` directive: the minimum Go version the module requires. It also selects language semantics (for example per-iteration loop variables from Go 1.22). Since Go 1.21 it is a hard requirement, not a hint.
- `toolchain` directive: the preferred toolchain for working in this module. With the default `GOTOOLCHAIN=auto`, an older local `go` command downloads and switches to the required toolchain automatically.
- `go mod init` in Go 1.26 and later writes `go 1.(N-1).0` (for example Go 1.27 writes `go 1.26.0`) so new modules stay compatible with both supported releases. Raise it with `go get go@1.27` when you need newer features.
- `tool` directive (Go 1.24+): track developer tools as module dependencies. Add with `go get -tool golang.org/x/tools/cmd/stringer`, run with `go tool stringer`.
- `go.sum` holds cryptographic hashes of every dependency. Commit both `go.mod` and `go.sum`.
- `go mod tidy` adds missing and removes unused requirements; run it before committing.

### Workspaces

`go work` lets you develop several local modules together without `replace` directives:

```bash
go work init ./api ./shared
go work use ./worker
```

This creates `go.work`. It is usually kept out of version control for libraries, but some monorepos commit it.

## Project layout

There is no enforced layout. A common, minimal structure for a service:

```text
myservice/
  go.mod
  go.sum
  cmd/
    api/
      main.go        # package main, wires dependencies and starts the server
    worker/
      main.go
  internal/          # importable only from inside this module (enforced by the go tool)
    user/
      handler.go
      service.go
      repository.go
  pkg/               # optional: code you deliberately want other modules to import
  migrations/
```

- `internal/` is enforced by the compiler: packages under it cannot be imported by other modules.
- Start flat (a single `main.go` and a few packages) and split only when it hurts. Group by feature (`user`, `order`) rather than by layer (`models`, `controllers`).

## Testing

Tests live next to the code in `_test.go` files and run with `go test ./...`.

### Table-driven tests

```go
package mathx

import "testing"

func Add(a, b int) int { return a + b }

func TestAdd(t *testing.T) {
	tests := []struct {
		name string
		a, b int
		want int
	}{
		{"positive", 2, 3, 5},
		{"negative", -2, -3, -5},
		{"zero", 0, 0, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Add(tt.a, tt.b); got != tt.want {
				t.Errorf("Add(%d, %d) = %d, want %d", tt.a, tt.b, got, tt.want)
			}
		})
	}
}
```

### Benchmarks with b.Loop

Go 1.24 added `testing.B.Loop`. Setup outside the loop is excluded from timing automatically, the function body runs once per `-count`, and the compiler keeps the loop body from being optimized away.

```go
func BenchmarkAdd(b *testing.B) {
	x, y := 2, 3 // setup, not timed
	for b.Loop() {
		Add(x, y)
	}
}
```

### Fuzzing

```go
func FuzzReverse(f *testing.F) {
	f.Add("hello")
	f.Fuzz(func(t *testing.T, s string) {
		if Reverse(Reverse(s)) != s {
			t.Errorf("double reverse mismatch for %q", s)
		}
	})
}
```

Useful commands:

```bash
go test ./...                         # all packages
go test -run TestAdd -v ./mathx       # one test, verbose
go test -race ./...                   # data race detector
go test -cover ./...                  # coverage summary
go test -bench . -benchmem ./mathx    # benchmarks
go test -fuzz FuzzReverse ./mathx     # fuzzing
```

Other testing helpers worth knowing: `t.Context()` (Go 1.24, cancelled when the test ends), `testing/synctest` (generally available since Go 1.25) for testing concurrent code with a fake clock, and `net/http/httptest` for HTTP handlers.

## Formatting and linting

- `gofmt -w .` (or `go fmt ./...`): the one canonical format. Run it on save.
- `go vet ./...`: built-in static checks. `go test` runs a subset of vet automatically.
- `go fix ./...`: rewritten in Go 1.26 on the analysis framework; it applies "modernizer" fixes that update code to newer idioms.
- [Staticcheck](https://staticcheck.dev/): `go install honnef.co/go/tools/cmd/staticcheck@latest`, then `staticcheck ./...`.
- [golangci-lint](https://golangci-lint.run/): runs many linters in one pass. Version 2 configs need `version: "2"` and put formatters (gofmt, goimports, gofumpt) under a separate `formatters` section; `golangci-lint migrate` converts v1 configs.

```yaml
# .golangci.yml
version: "2"
linters:
  enable:
    - staticcheck
    - errcheck
    - govet
formatters:
  enable:
    - gofmt
    - goimports
```

## net/http routing (Go 1.22+)

Since Go 1.22, `http.ServeMux` supports HTTP methods and path wildcards, which covers many cases that previously needed a third-party router.

```go
package main

import (
	"fmt"
	"log"
	"net/http"
)

func main() {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /items/{id}", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "item %s\n", r.PathValue("id"))
	})
	mux.HandleFunc("POST /items", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusCreated)
	})
	mux.HandleFunc("GET /files/{path...}", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "file %s\n", r.PathValue("path"))
	})
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintln(w, "home") // exact match for "/" only
	})

	log.Fatal(http.ListenAndServe(":8080", mux))
}
```

- `GET` patterns also match `HEAD`.
- `{name...}` matches the rest of the path; `{$}` anchors a pattern ending in a slash to an exact match.
- When two patterns overlap, the more specific one wins; truly conflicting registrations panic at startup.
- A request whose path matches but method does not gets `405 Method Not Allowed` with an `Allow` header.

For request binding, validation and middleware chains, see [Gin](./gin.md).

## Notable recent changes

Go 1.27 (August 2026):

- Generic methods: method declarations can have their own type parameters. Interface methods still cannot.
- `encoding/json/v2` and `encoding/json/jsontext` are part of the standard library without `GOEXPERIMENT`.
- New packages, including `uuid` (RFC 9562 UUIDs with `New`, `NewV4`, `NewV7`, `Parse`) and `crypto/mldsa` (post-quantum signatures).
- Faster small allocations; the goroutine leak profile is generally available.
- Requires macOS 13 Ventura or later on macOS.

```go
type Store struct{ data map[string]any }

// Go 1.27+: a method with its own type parameter.
func (s *Store) Get[T any](key string) (T, bool) {
	v, ok := s.data[key].(T)
	return v, ok
}

// n, ok := s.Get[int]("count")
```

Go 1.26 (February 2026):

- The built-in `new` accepts an expression: `p := new(int64(300))`.
- The Green Tea garbage collector is on by default (opt out with `GOEXPERIMENT=nogreenteagc`).
- `errors.AsType`, a generic, type-safe alternative to `errors.As`:

```go
if pe, ok := errors.AsType[*fs.PathError](err); ok {
	log.Println("path:", pe.Path)
}
```

- `go fix` rewritten with modernizers; `go mod init` defaults to the previous Go version.

Go 1.25 (August 2025):

- `GOMAXPROCS` respects Linux cgroup CPU limits by default (container-aware) and updates if limits change.
- `sync.WaitGroup.Go` starts a goroutine and handles `Add`/`Done` for you; `go vet` gained a `waitgroup` check.
- `testing/synctest` became generally available.

## Cross-compiling

Set `GOOS` and `GOARCH`; no extra toolchain is needed for pure Go code.

```bash
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -o bin/api ./cmd/api
GOOS=windows GOARCH=amd64 go build -o bin/api.exe ./cmd/api
go tool dist list   # all supported GOOS/GOARCH pairs
```

```powershell
$env:GOOS = "linux"; $env:GOARCH = "amd64"; $env:CGO_ENABLED = "0"
go build -o bin/api ./cmd/api
```

`CGO_ENABLED=0` produces a static binary that runs in minimal container images (`scratch`, distroless). Add `-ldflags "-s -w"` to strip debug info and `-trimpath` for reproducible paths.

## Orientation for C# and Node developers

| Topic | Go | C# (.NET) | Node.js |
| --- | --- | --- | --- |
| Output | Single native binary | IL plus runtime, or Native AOT | JS run by the Node runtime |
| Concurrency | Goroutines and channels, blocking-style code | `async`/`await`, Tasks | Event loop, `async`/`await` |
| Errors | Returned `error` values, `errors.Is`/`As` | Exceptions | Exceptions and rejected promises |
| Packages | Modules (`go.mod`), fetched from VCS via proxy | NuGet | npm |
| Types | Structs, interfaces satisfied implicitly, generics | Classes, explicit interfaces, generics | Dynamic (TypeScript adds types) |
| Formatting | `gofmt`, no options | `dotnet format`, configurable | Prettier or ESLint, configurable |
| HTTP | `net/http` in the standard library | ASP.NET Core | `node:http`, Express, Fastify |

Common adjustments: there are no exceptions for normal control flow, no classes or inheritance (use composition and small interfaces), and `nil` maps, slices and interfaces each behave differently.

## Production tips

- Always set server timeouts (`ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout`, `IdleTimeout`); the zero values mean no timeout.
- Pass `context.Context` as the first argument through request-scoped calls and respect cancellation.
- Run `go test -race` in CI and `govulncheck ./...` (from `golang.org/x/vuln`) to find known vulnerabilities in reachable code.
- Use `log/slog` for structured logging.
- Pin the `go` directive to the lowest version you support and let `toolchain` express what you build with.

## References

- [Go downloads](https://go.dev/dl/)
- [Release history](https://go.dev/doc/devel/release)
- [Go 1.27 release notes](https://go.dev/doc/go1.27)
- [Go 1.26 release notes](https://go.dev/doc/go1.26)
- [Go modules reference](https://go.dev/ref/mod)
- [Go toolchains](https://go.dev/doc/toolchain)
- [Organizing a Go module](https://go.dev/doc/modules/layout)
- [Routing enhancements for Go 1.22](https://go.dev/blog/routing-enhancements)
- [Go fuzzing](https://go.dev/doc/security/fuzz/)
- [golangci-lint](https://golangci-lint.run/)
