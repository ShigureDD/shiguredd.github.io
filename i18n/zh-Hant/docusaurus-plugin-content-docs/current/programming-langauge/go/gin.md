---
sidebar_position: 2
description: Gin Web 框架筆記，涵蓋版本、路由、綁定及驗證、中介軟件、CORS、優雅關閉、測試及生產環境設定。
author: ShigureDD
tags:
  - Go
  - Gin
keywords:
  - gin tutorial
  - gin golang
  - gin binding validation
  - gin middleware cors
  - gin graceful shutdown
last_update:
  date: 2026/12/17 GMT+8
  author: ShigureDD
---

# Gin

Gin 是一個建基於 `net/http` 的 Go HTTP Web 框架，具備快速的 radix-tree 路由器、包裝請求及回應的 `gin.Context`、附驗證功能的 struct 綁定，以及龐大的中介軟件生態（`gin-contrib`）。如果你寫 JSON API 並希望開箱即有綁定、驗證及中介軟件，可以選用它。如果只需要幾條路由，標準函式庫的 `http.ServeMux`（Go 1.22+）可能已經足夠；請參閱 [Go 概覽](./overview.md#nethttp-routing-go-122)。

## 目前版本

| 項目 | 值 |
| --- | --- |
| 最新穩定版 | v1.12.0（[發佈說明](https://github.com/gin-gonic/gin/releases)） |
| 發佈日期 | 2026-02-28 |
| 最低 Go 版本 | 1.25 |
| 授權 | MIT |
| 驗證器 | `github.com/go-playground/validator/v10` |

已於 2026 年 12 月對照官方文件核實。

近期變更：

- v1.12.0：發佈公告列出 BSON 支援、`gin.Context` 改進及效能優化。在 v1 內保持 API 相容。
- v1.11.0：透過 `RunQUIC` 提供實驗性 HTTP/3（使用 quic-go）、純文字綁定（`BindPlain`、`ShouldBindPlain`）、表單陣列的 collection format（`collection_format` tag），以及 `unixMilli`/`unixMicro` 時間格式。

## 安裝及最簡伺服器

```bash
go mod init example.com/api
go get github.com/gin-gonic/gin@latest
```

```go
package main

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

func main() {
	r := gin.Default() // includes Logger and Recovery middleware

	r.GET("/ping", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"message": "pong"})
	})

	r.Run(":8080") // fine for local use; see graceful shutdown below for production
}
```

`gin.New()` 會建立一個沒有任何中介軟件的 engine，讓你自行決定加入甚麼。

## 路由、群組及參數

```go
r := gin.New()
r.Use(gin.Logger(), gin.Recovery())

api := r.Group("/api/v1")
{
	users := api.Group("/users")
	users.GET("", listUsers)          // GET /api/v1/users?page=2&q=tom
	users.GET("/:id", getUser)        // GET /api/v1/users/42
	users.POST("", createUser)
	users.DELETE("/:id", deleteUser)

	api.GET("/files/*path", getFile)  // *path matches the rest, including slashes
}

func listUsers(c *gin.Context) {
	q := c.Query("q")                   // "" if missing
	page := c.DefaultQuery("page", "1") // default when missing
	c.JSON(http.StatusOK, gin.H{"q": q, "page": page})
}

func getUser(c *gin.Context) {
	id := c.Param("id")
	c.JSON(http.StatusOK, gin.H{"id": id})
}
```

`r.Group` 後面的大括號只是視覺上的區塊，對作用域沒有任何影響。

## 綁定及驗證

Gin 可以把 JSON、XML、YAML、表單、query、URI 及 header 資料綁定到 struct，並透過 `binding` struct tag 中的 validator v10 標籤進行驗證。

```go
type CreateUserRequest struct {
	Name  string `json:"name"  binding:"required,min=2,max=50"`
	Email string `json:"email" binding:"required,email"`
	Age   int    `json:"age"   binding:"omitempty,gte=0,lte=130"`
	Role  string `json:"role"  binding:"required,oneof=admin member guest"`
}

type UserURI struct {
	ID string `uri:"id" binding:"required,uuid"`
}

type ListQuery struct {
	Page int    `form:"page,default=1" binding:"gte=1"`
	Size int    `form:"size,default=20" binding:"gte=1,lte=100"`
	Sort string `form:"sort" binding:"omitempty,oneof=name created"`
}

func createUser(c *gin.Context) {
	var req CreateUserRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusCreated, req)
}

func deleteUser(c *gin.Context) {
	var uri UserURI
	if err := c.ShouldBindUri(&uri); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.Status(http.StatusNoContent)
}
```

- 優先使用 `ShouldBind*`（回傳錯誤），而不是 `Bind*`/`MustBindWith`（會以 400 中止並代你寫入狀態碼，令自訂錯誤內容變得麻煩）。
- 請求內容只能讀取一次。當多次綁定都需要讀取內容時，使用 `c.ShouldBindBodyWith(&obj, binding.JSON)`（或 `ShouldBindBodyWithJSON`）。
- 數字或 bool 欄位加上 `required` 時，零值會驗證失敗。如果 `0` 或 `false` 是有效輸入，請改用指標（`*int`）。
- 要把驗證錯誤轉為逐個欄位的訊息，用 `errors.As` 斷言為 `validator.ValidationErrors`，然後讀取每一項的 `Field()` 及 `Tag()`。

## 中介軟件

中介軟件是一個 `gin.HandlerFunc`，它呼叫 `c.Next()` 執行鏈中其餘部分，或呼叫 `c.Abort*` 停止執行。

```go
import (
	"crypto/rand"
	"log/slog"
	"time"

	"github.com/gin-gonic/gin"
)

func RequestID() gin.HandlerFunc {
	return func(c *gin.Context) {
		id := c.GetHeader("X-Request-ID")
		if id == "" {
			id = rand.Text() // Go 1.24+
		}
		c.Set("requestID", id)
		c.Header("X-Request-ID", id)
		c.Next()
	}
}

func AccessLog(logger *slog.Logger) gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		logger.Info("request",
			"method", c.Request.Method,
			"path", c.FullPath(),
			"status", c.Writer.Status(),
			"duration", time.Since(start),
			"request_id", c.GetString("requestID"),
		)
	}
}

func RequireAPIKey(key string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.GetHeader("X-API-Key") != key {
			c.AbortWithStatusJSON(401, gin.H{"error": "unauthorized"})
			return
		}
		c.Next()
	}
}
```

用 `r.Use(...)` 套用到全域，用 `api.Use(...)` 套用到群組，或在個別路由列出 handler：`r.GET("/admin", RequireAPIKey(k), adminHandler)`。

內建中介軟件：`gin.Logger()`（存取日誌）、`gin.Recovery()`（把 panic 轉為 500 回應）、`gin.BasicAuth(...)`。

### 使用 gin-contrib/cors 處理 CORS

```bash
go get github.com/gin-contrib/cors
```

```go
import "github.com/gin-contrib/cors"

r.Use(cors.New(cors.Config{
	AllowOrigins:     []string{"https://app.example.com"},
	AllowMethods:     []string{"GET", "POST", "PUT", "PATCH", "DELETE"},
	AllowHeaders:     []string{"Origin", "Content-Type", "Authorization"},
	ExposeHeaders:    []string{"X-Request-ID"},
	AllowCredentials: true,
	MaxAge:           12 * time.Hour,
}))
```

`AllowAllOrigins: true` 不能與 `AllowCredentials: true` 同時使用。像 `https://*.example.com` 這類模式要用 `AllowWildcard: true`，自訂邏輯則用 `AllowOriginFunc`。

## 錯誤處理

保持 handler 精簡並集中處理錯誤回應：handler 用 `c.Error(err)` 記錄錯誤，再由一個中介軟件把錯誤對應為 HTTP 回應。

```go
var ErrNotFound = errors.New("not found")

func ErrorHandler() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Next()
		if len(c.Errors) == 0 || c.Writer.Written() {
			return
		}
		err := c.Errors.Last().Err
		switch {
		case errors.Is(err, ErrNotFound):
			c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
		default:
			c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		}
	}
}

func getOrder(c *gin.Context) {
	order, err := findOrder(c.Request.Context(), c.Param("id"))
	if err != nil {
		_ = c.Error(err)
		return
	}
	c.JSON(http.StatusOK, order)
}
```

切勿把原始的內部錯誤字串回傳給客戶端；應連同 request ID 記錄到日誌。

## 優雅關閉

透過你自己的 `http.Server` 執行 Gin，以便控制逾時及關閉流程。

```go
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
)

func main() {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(gin.Recovery())
	if err := r.SetTrustedProxies([]string{"10.0.0.0/8"}); err != nil {
		log.Fatal(err)
	}
	r.GET("/healthz", func(c *gin.Context) { c.Status(http.StatusOK) })

	srv := &http.Server{
		Addr:              ":8080",
		Handler:           r,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("listen: %v", err)
		}
	}()

	<-ctx.Done()
	stop() // restore default signal handling so a second Ctrl+C kills immediately

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("forced shutdown: %v", err)
	}
}
```

## 使用 httptest 測試

`*gin.Engine` 是一個 `http.Handler`，所以你可以直接呼叫 `ServeHTTP`，無需開啟連接埠。

```go
package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func setupRouter() *gin.Engine {
	r := gin.New()
	r.GET("/ping", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"message": "pong"}) })
	r.POST("/users", createUser)
	return r
}

func TestPing(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := setupRouter()

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/ping", nil)
	r.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if !strings.Contains(w.Body.String(), "pong") {
		t.Errorf("body = %s", w.Body.String())
	}
}

func TestCreateUserValidation(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := setupRouter()

	body := strings.NewReader(`{"name":"T","email":"bad"}`)
	req := httptest.NewRequest(http.MethodPost, "/users", body)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	if w.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", w.Code)
	}
}
```

## 專案結構

```text
api/
  go.mod
  cmd/
    api/
      main.go            # config, logger, DB, router, http.Server, shutdown
  internal/
    http/
      router.go          # builds *gin.Engine, groups, middleware
      middleware/
        requestid.go
        errors.go
    user/
      handler.go         # gin handlers: bind, call service, render
      service.go         # business logic, no gin imports
      repository.go      # database access
    config/
      config.go
```

把 `gin.Context` 留在 handler 層。傳遞 `c.Request.Context()`（一個 `context.Context`）給 service，讓業務邏輯無需 Gin 也能測試。

## Gin 對比 net/http、Echo、Chi 及 Fiber

| | Gin | net/http（Go 1.22+ mux） | Echo | Chi | Fiber |
| --- | --- | --- | --- | --- | --- |
| 建基於 | `net/http` | 標準函式庫 | `net/http` | `net/http` | fasthttp |
| Handler 型別 | `func(*gin.Context)` | `http.Handler` | v5 中為 `func(*echo.Context) error` | `http.Handler` | `func(fiber.Ctx) error` |
| 方法及路徑參數 | 有 | 有（自 1.22 起） | 有 | 有 | 有 |
| 綁定及驗證 | 內建（validator v10） | 需自行處理 | 內建綁定，可接入驗證器 | 需自行處理 | 內建綁定，驗證器可設定 |
| 中介軟件生態 | 龐大（`gin-contrib`） | 純 `func(http.Handler) http.Handler` | 龐大 | 相容任何 `net/http` 中介軟件 | 龐大，但只適用於 Fiber |
| 備註 | 成熟、廣泛使用、穩定的 v1 API | 無依賴 | v5（2026 年 1 月）把 Context 改為 struct 並採用 `log/slog` | 輕量路由器，符合慣用寫法 | 不相容 `net/http`；v3 是目前的主要版本 |

大致建議：細小的服務及函式庫用 `net/http`；想在標準 handler 之上用輕量路由器就選 Chi；想要綁定、驗證等一應俱全就選 Gin 或 Echo；只有在接受 fasthttp 的取捨時才選 Fiber。

## 生產環境建議

- 呼叫 `gin.SetMode(gin.ReleaseMode)`（或設定 `GIN_MODE=release`）以關閉除錯用的路由日誌。
- 設定受信任的 proxy。Gin 預設信任所有 proxy，因此 `c.ClientIP()` 會相信偽造的 `X-Forwarded-For`。使用 `r.SetTrustedProxies([]string{"10.0.0.0/8"})`；不在 proxy 後面時用 `r.SetTrustedProxies(nil)`；在已知 CDN 後面時用 `r.TrustedPlatform = gin.PlatformCloudflare`（或其他平台常數）。
- 用你自己的 `http.Server` 提供服務，並設定 `ReadHeaderTimeout`、`ReadTimeout`、`WriteTimeout` 及 `IdleTimeout`；`r.Run()` 不設任何逾時。
- 不要在生命週期長於 handler 的 goroutine 中使用 `*gin.Context`。請使用 `c.Copy()` 或只傳遞所需的值，並用 `c.Request.Context()` 處理取消。
- 限制請求內容大小，例如在中介軟件中使用 `http.MaxBytesReader`。
- 用 `c.FullPath()`（路由模式）而不是原始 URL 作為 metrics 標籤，以避免高基數問題。
- 使用 `gin.New()` 時，記得加入 `gin.Recovery()`（或你自己的 recovery 中介軟件）。

## 參考資料

- [Gin documentation](https://gin-gonic.com/en/docs/)
- [Gin releases on GitHub](https://github.com/gin-gonic/gin/releases)
- [Gin package reference](https://pkg.go.dev/github.com/gin-gonic/gin)
- [validator v10](https://pkg.go.dev/github.com/go-playground/validator/v10)
- [gin-contrib/cors](https://github.com/gin-contrib/cors)
- [net/http Server.Shutdown](https://pkg.go.dev/net/http#Server.Shutdown)
- [Echo](https://echo.labstack.com/), [Chi](https://go-chi.io/), [Fiber](https://gofiber.io/)
