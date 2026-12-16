---
sidebar_position: 2
description: Gin web framework notes covering versions, routing, binding and validation, middleware, CORS, graceful shutdown, testing and production settings.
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

Gin is an HTTP web framework for Go built on `net/http`, with a fast radix-tree router, a `gin.Context` that wraps the request and response, struct binding with validation, and a large middleware ecosystem (`gin-contrib`). Pick it for JSON APIs where you want binding, validation and middleware out of the box. If you only need a few routes, the standard library `http.ServeMux` (Go 1.22+) may be enough; see the [Go overview](./overview.md#nethttp-routing-go-122).

## Current versions

| Item | Value |
| --- | --- |
| Latest stable | v1.12.0 ([release notes](https://github.com/gin-gonic/gin/releases)) |
| Released | 2026-02-28 |
| Minimum Go | 1.25 |
| Licence | MIT |
| Validator | `github.com/go-playground/validator/v10` |

Checked against the official docs in December 2026.

Recent changes:

- v1.12.0: the release announcement lists BSON support, `gin.Context` improvements and performance work. It stays API compatible within v1.
- v1.11.0: experimental HTTP/3 via `RunQUIC` (uses quic-go), plain-text binding (`BindPlain`, `ShouldBindPlain`), collection formats for form arrays (`collection_format` tag) and `unixMilli`/`unixMicro` time formats.

## Install and minimal server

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

`gin.New()` gives an engine with no middleware, so you choose exactly what to add.

## Routing, groups and parameters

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

The braces after `r.Group` are only a visual block; they have no effect on scoping.

## Binding and validation

Gin binds JSON, XML, YAML, form, query, URI and header data into structs and validates them with validator v10 tags in the `binding` struct tag.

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

- Prefer `ShouldBind*` (returns the error) over `Bind*`/`MustBindWith` (aborts with 400 and writes the status for you, which makes custom error bodies awkward).
- The request body can be read only once. Use `c.ShouldBindBodyWith(&obj, binding.JSON)` (or `ShouldBindBodyWithJSON`) when several bindings need the body.
- `required` on a number or bool fails for the zero value. Use a pointer (`*int`) when `0` or `false` is a valid input.
- To turn validation errors into field-level messages, type-assert to `validator.ValidationErrors` with `errors.As` and read `Field()` and `Tag()` on each entry.

## Middleware

A middleware is a `gin.HandlerFunc` that calls `c.Next()` to run the rest of the chain or `c.Abort*` to stop it.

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

Attach globally with `r.Use(...)`, per group with `api.Use(...)`, or per route by listing handlers: `r.GET("/admin", RequireAPIKey(k), adminHandler)`.

Built-ins: `gin.Logger()` (access log), `gin.Recovery()` (turns panics into 500 responses), `gin.BasicAuth(...)`.

### CORS with gin-contrib/cors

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

`AllowAllOrigins: true` cannot be combined with `AllowCredentials: true`. Use `AllowWildcard: true` for patterns like `https://*.example.com`, or `AllowOriginFunc` for custom logic.

## Error handling

Keep handlers small and centralise error responses: handlers record errors with `c.Error(err)`, and one middleware maps them to HTTP responses.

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

Never return raw internal error strings to clients; log them with the request ID instead.

## Graceful shutdown

Run Gin through your own `http.Server` so you control timeouts and shutdown.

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

## Testing with httptest

A `*gin.Engine` is an `http.Handler`, so you can call `ServeHTTP` directly without opening a port.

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

## Project layout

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

Keep `gin.Context` in the handler layer. Pass `c.Request.Context()` (a `context.Context`) to services, so business logic stays testable without Gin.

## Gin vs net/http vs Echo, Chi and Fiber

| | Gin | net/http (Go 1.22+ mux) | Echo | Chi | Fiber |
| --- | --- | --- | --- | --- | --- |
| Built on | `net/http` | Standard library | `net/http` | `net/http` | fasthttp |
| Handler type | `func(*gin.Context)` | `http.Handler` | `func(*echo.Context) error` in v5 | `http.Handler` | `func(fiber.Ctx) error` |
| Method and path params | Yes | Yes (since 1.22) | Yes | Yes | Yes |
| Binding and validation | Built in (validator v10) | Do it yourself | Binding built in, plug in a validator | Do it yourself | Binding built in, configurable validator |
| Middleware ecosystem | Large (`gin-contrib`) | Plain `func(http.Handler) http.Handler` | Large | Compatible with any `net/http` middleware | Large, but Fiber-specific |
| Notes | Mature, widely used, stable v1 API | No dependencies | v5 (January 2026) made Context a struct and adopted `log/slog` | Thin router, idiomatic | Not `net/http` compatible; v3 is the current major |

Rough guidance: use `net/http` for small services and libraries, Chi when you want a thin router over standard handlers, Gin or Echo when you want binding, validation and batteries included, and Fiber only if you accept the fasthttp trade-offs.

## Production tips

- Call `gin.SetMode(gin.ReleaseMode)` (or set `GIN_MODE=release`) to silence debug route logging.
- Configure trusted proxies. By default Gin trusts all proxies, so `c.ClientIP()` will believe a spoofed `X-Forwarded-For`. Use `r.SetTrustedProxies([]string{"10.0.0.0/8"})`, `r.SetTrustedProxies(nil)` when not behind a proxy, or `r.TrustedPlatform = gin.PlatformCloudflare` (or another platform constant) behind a known CDN.
- Serve with your own `http.Server` and set `ReadHeaderTimeout`, `ReadTimeout`, `WriteTimeout` and `IdleTimeout`; `r.Run()` uses no timeouts.
- Do not use `*gin.Context` in a goroutine that outlives the handler. Use `c.Copy()` or pass only the values you need, and use `c.Request.Context()` for cancellation.
- Limit request body size, for example with `http.MaxBytesReader` in a middleware.
- Use `c.FullPath()` (the route pattern) rather than the raw URL as a metrics label to avoid high cardinality.
- Add `gin.Recovery()` (or your own recovery middleware) when using `gin.New()`.

## References

- [Gin documentation](https://gin-gonic.com/en/docs/)
- [Gin releases on GitHub](https://github.com/gin-gonic/gin/releases)
- [Gin package reference](https://pkg.go.dev/github.com/gin-gonic/gin)
- [validator v10](https://pkg.go.dev/github.com/go-playground/validator/v10)
- [gin-contrib/cors](https://github.com/gin-contrib/cors)
- [net/http Server.Shutdown](https://pkg.go.dev/net/http#Server.Shutdown)
- [Echo](https://echo.labstack.com/), [Chi](https://go-chi.io/), [Fiber](https://gofiber.io/)
