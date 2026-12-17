---
sidebar_position: 1
description: Go 概覽，涵蓋目前版本、支援政策、modules、toolchain 指令、專案結構、測試、lint、路由及交叉編譯。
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

# Go 概覽

Go 是一門靜態型別、編譯式、具備垃圾回收的語言，內建並行機制（goroutine 及 channel），語言本身細小而穩定。它會為每個目標平台產生單一原生執行檔，因此很適合用來寫 HTTP API、CLI、基礎設施工具及網絡服務。如果你需要豐富的 GUI 工具包、大量數值運算或數據科學工作（Python 的生態較完整），或者非常精細的記憶體控制（Rust 或 C++），Go 就沒那麼適合。

## 目前版本

| 版本 | 發佈日期 | 狀態（2026 年 12 月） | 備註 |
| --- | --- | --- | --- |
| Go 1.27 | 2026-08-19 | 支援中（最新） | [發佈說明](https://go.dev/doc/go1.27) |
| Go 1.26 | 2026-02-10 | 支援至 Go 1.28 推出為止 | [發佈說明](https://go.dev/doc/go1.26) |
| Go 1.25 | 2025-08-12 | Go 1.27 推出後已停止支援 | [發佈說明](https://go.dev/doc/go1.25) |

已於 2026 年 12 月對照官方文件核實。修補版本（例如 `go1.27.1`）會定期推出；最新一版請參閱 [release history](https://go.dev/doc/devel/release)。

發佈政策：

- 大約每六個月（二月及八月）推出一個新的主要版本。
- 每個主要版本會一直獲支援，直至再有兩個更新的主要版本推出為止。實際上即是最近兩個主要版本會透過次要修訂版本獲得安全及重大修正。
- [Go 1 相容性承諾](https://go.dev/doc/go1compat) 代表為較舊 Go 1.x 版本編寫的程式碼，在較新版本上仍然可以編譯。

## 安裝

從 [go.dev/dl](https://go.dev/dl/) 下載安裝程式，或使用套件管理器：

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

`go env GOPATH` 會顯示已下載的 modules 及 `go install` 安裝的執行檔所在位置（`$GOPATH/bin`，請把它加入 `PATH`）。

## Modules：go.mod 及 go.sum

每個專案都是一個 module，由根目錄的 `go.mod` 檔案定義。

```bash
mkdir hello && cd hello
go mod init example.com/hello
go get github.com/gin-gonic/gin@latest
go mod tidy
go run .
```

一個典型的 `go.mod`：

```text
module example.com/hello

go 1.26.0

toolchain go1.27.1

require github.com/gin-gonic/gin v1.12.0

tool golang.org/x/tools/cmd/stringer
```

- `go` 指令：module 所需的最低 Go 版本。它亦決定語言語義（例如由 Go 1.22 起每次迭代獨立的迴圈變數）。自 Go 1.21 起，這是硬性要求，而不只是提示。
- `toolchain` 指令：在此 module 中工作時首選的 toolchain。在預設的 `GOTOOLCHAIN=auto` 下，本機較舊的 `go` 指令會自動下載並切換至所需的 toolchain。
- 在 Go 1.26 及之後，`go mod init` 會寫入 `go 1.(N-1).0`（例如 Go 1.27 會寫入 `go 1.26.0`），讓新 module 同時相容兩個受支援的版本。需要較新功能時，可用 `go get go@1.27` 提升版本。
- `tool` 指令（Go 1.24+）：把開發工具當作 module 依賴來追蹤。用 `go get -tool golang.org/x/tools/cmd/stringer` 加入，用 `go tool stringer` 執行。
- `go.sum` 保存每個依賴的加密雜湊值。`go.mod` 及 `go.sum` 兩者都要提交。
- `go mod tidy` 會加入缺少的依賴並移除未使用的依賴；提交前請先執行。

### Workspaces

`go work` 讓你同時開發多個本機 module，而無需使用 `replace` 指令：

```bash
go work init ./api ./shared
go work use ./worker
```

這會建立 `go.work`。對於函式庫，它通常不納入版本控制，但有些 monorepo 會提交它。

## 專案結構

Go 沒有強制的專案結構。以下是一個服務常見的精簡結構：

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

- `internal/` 由編譯器強制執行：其下的 package 不能被其他 module import。
- 先以扁平結構開始（單一 `main.go` 加幾個 package），到真正不便時才拆分。按功能分組（`user`、`order`），而不是按層分組（`models`、`controllers`）。

## 測試

測試放在程式碼旁邊的 `_test.go` 檔案中，用 `go test ./...` 執行。

### 表格驅動測試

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

### 使用 b.Loop 的基準測試

Go 1.24 加入了 `testing.B.Loop`。迴圈外的準備工作會自動排除於計時之外，函數本體每個 `-count` 只執行一次，而且編譯器不會把迴圈本體優化掉。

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

實用指令：

```bash
go test ./...                         # all packages
go test -run TestAdd -v ./mathx       # one test, verbose
go test -race ./...                   # data race detector
go test -cover ./...                  # coverage summary
go test -bench . -benchmem ./mathx    # benchmarks
go test -fuzz FuzzReverse ./mathx     # fuzzing
```

其他值得認識的測試輔助工具：`t.Context()`（Go 1.24，測試結束時會被取消）、`testing/synctest`（自 Go 1.25 起正式可用），用假時鐘測試並行程式碼，以及用於 HTTP handler 的 `net/http/httptest`。

## 格式化及 lint

- `gofmt -w .`（或 `go fmt ./...`）：唯一的標準格式。建議儲存時自動執行。
- `go vet ./...`：內建靜態檢查。`go test` 會自動執行其中一部分 vet 檢查。
- `go fix ./...`：在 Go 1.26 以 analysis framework 重寫；它會套用「modernizer」修正，把程式碼更新為較新的寫法。
- [Staticcheck](https://staticcheck.dev/)：先 `go install honnef.co/go/tools/cmd/staticcheck@latest`，再執行 `staticcheck ./...`。
- [golangci-lint](https://golangci-lint.run/)：一次過執行多個 linter。第 2 版設定需要 `version: "2"`，並把 formatter（gofmt、goimports、gofumpt）放在獨立的 `formatters` 區段；`golangci-lint migrate` 可轉換 v1 設定。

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

## net/http 路由（Go 1.22+） {#nethttp-routing-go-122}

自 Go 1.22 起，`http.ServeMux` 支援 HTTP 方法及路徑萬用字元，涵蓋了很多以往需要第三方路由器的情況。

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

- `GET` 模式亦會配對 `HEAD`。
- `{name...}` 配對路徑餘下的部分；`{$}` 令以斜線結尾的模式只作完全配對。
- 當兩個模式重疊時，較具體的一個勝出；真正互相衝突的註冊會在啟動時 panic。
- 路徑配對但方法不配對的請求會得到 `405 Method Not Allowed`，並附帶 `Allow` header。

請求綁定、驗證及中介軟件鏈，請參閱 [Gin](./gin.md)。

## 近期重要變更

Go 1.27（2026 年 8 月）：

- 泛型方法：方法宣告可以有自己的型別參數。介面方法仍然不可以。
- `encoding/json/v2` 及 `encoding/json/jsontext` 已成為標準函式庫的一部分，無需 `GOEXPERIMENT`。
- 新 package，包括 `uuid`（RFC 9562 UUID，提供 `New`、`NewV4`、`NewV7`、`Parse`）及 `crypto/mldsa`（後量子簽名）。
- 更快的細小記憶體分配；goroutine leak profile 已正式可用。
- 在 macOS 上需要 macOS 13 Ventura 或以上。

```go
type Store struct{ data map[string]any }

// Go 1.27+: a method with its own type parameter.
func (s *Store) Get[T any](key string) (T, bool) {
	v, ok := s.data[key].(T)
	return v, ok
}

// n, ok := s.Get[int]("count")
```

Go 1.26（2026 年 2 月）：

- 內建的 `new` 接受表達式：`p := new(int64(300))`。
- Green Tea 垃圾回收器預設啟用（可用 `GOEXPERIMENT=nogreenteagc` 停用）。
- `errors.AsType`，一個泛型、型別安全的 `errors.As` 替代品：

```go
if pe, ok := errors.AsType[*fs.PathError](err); ok {
	log.Println("path:", pe.Path)
}
```

- `go fix` 以 modernizer 重寫；`go mod init` 預設使用上一個 Go 版本。

Go 1.25（2025 年 8 月）：

- `GOMAXPROCS` 預設遵從 Linux cgroup 的 CPU 限制（容器感知），並會在限制改變時更新。
- `sync.WaitGroup.Go` 會啟動 goroutine 並代你處理 `Add`/`Done`；`go vet` 新增了 `waitgroup` 檢查。
- `testing/synctest` 正式可用。

## 交叉編譯

設定 `GOOS` 及 `GOARCH` 即可；純 Go 程式碼無需額外 toolchain。

```bash
GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -o bin/api ./cmd/api
GOOS=windows GOARCH=amd64 go build -o bin/api.exe ./cmd/api
go tool dist list   # all supported GOOS/GOARCH pairs
```

```powershell
$env:GOOS = "linux"; $env:GOARCH = "amd64"; $env:CGO_ENABLED = "0"
go build -o bin/api ./cmd/api
```

`CGO_ENABLED=0` 會產生靜態執行檔，可在精簡的容器映像（`scratch`、distroless）中執行。加上 `-ldflags "-s -w"` 可去除除錯資訊，加上 `-trimpath` 可得到可重現的路徑。

## 給 C# 及 Node 開發者的對照

| 主題 | Go | C# (.NET) | Node.js |
| --- | --- | --- | --- |
| 輸出 | 單一原生執行檔 | IL 加 runtime，或 Native AOT | 由 Node runtime 執行的 JS |
| 並行 | Goroutine 及 channel，阻塞式寫法 | `async`/`await`、Task | Event loop、`async`/`await` |
| 錯誤 | 回傳 `error` 值，`errors.Is`/`As` | Exception | Exception 及被 reject 的 promise |
| 套件 | Modules（`go.mod`），經 proxy 從 VCS 取得 | NuGet | npm |
| 型別 | Struct、隱式實作的介面、泛型 | Class、顯式介面、泛型 | 動態型別（TypeScript 加入型別） |
| 格式化 | `gofmt`，無選項 | `dotnet format`，可設定 | Prettier 或 ESLint，可設定 |
| HTTP | 標準函式庫中的 `net/http` | ASP.NET Core | `node:http`、Express、Fastify |

常見的思維調整：一般流程控制不使用 exception，沒有 class 或繼承（改用組合及細小的介面），而且 `nil` 的 map、slice 及 interface 各自行為不同。

## 生產環境建議

- 一定要設定伺服器逾時（`ReadHeaderTimeout`、`ReadTimeout`、`WriteTimeout`、`IdleTimeout`）；零值代表沒有逾時。
- 在請求範圍內的呼叫中，把 `context.Context` 作為第一個參數傳遞，並遵從取消訊號。
- 在 CI 中執行 `go test -race` 及 `govulncheck ./...`（來自 `golang.org/x/vuln`），找出可到達程式碼中的已知漏洞。
- 使用 `log/slog` 做結構化日誌。
- 把 `go` 指令固定在你支援的最低版本，並用 `toolchain` 表示你實際用來建置的版本。

## 參考資料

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
