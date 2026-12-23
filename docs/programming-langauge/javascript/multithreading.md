---
sidebar_position: 2
description: Run CPU-bound JavaScript in parallel with Node.js worker_threads and Web Workers, covering messages, transfers, a worker pool and SharedArrayBuffer with Atomics.
author: ShigureDD
tags:
  - JavaScript
  - Async
  - Performance
keywords:
  - javascript multithreading
  - node.js worker_threads
  - web workers module worker
  - sharedarraybuffer atomics
  - worker pool
  - coop coep cross-origin isolation
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Multithreading in JavaScript

JavaScript code runs on one thread per event loop. That is enough for most servers and pages, because I/O is asynchronous and the waiting happens outside your code. It stops being enough when your own code computes for a long time: parsing a huge file, resizing images, hashing, compression, simulations. Then you need more threads, and in JavaScript that means **workers**: Node.js `worker_threads` on the server and Web Workers in the browser.

Checked in December 2026. The Node.js examples were run on Node.js v24.22.1 on Windows; the API details were checked against the Node.js v26.15.1 docs and MDN. The browser example was not executed for this page.

## Why one thread, and when more threads help

Each event loop runs one callback at a time, to completion. Nothing else on that loop runs until the callback returns. A worker is a separate event loop with its own JavaScript engine instance (its own heap and globals) on its own OS thread. Workers do not share variables; they talk by sending messages, and optionally by sharing raw memory.

| Workload | Do workers help? | Why |
| --- | --- | --- |
| CPU-bound JavaScript (parsing, crypto in JS, image math) | Yes | The work runs in parallel on other cores and the main loop stays responsive |
| I/O-bound (HTTP calls, database queries, file reads) | Rarely | Node.js already does I/O asynchronously; the Node.js docs say the built-in async I/O is more efficient than workers can be |
| Many small, quick tasks | No | Creating a worker and copying messages costs more than the task |
| Blocking native calls in Node.js (`fs`, `crypto.pbkdf2`, `zlib`) | Usually not needed | Their async versions already run on the libuv thread pool |

The rule of thumb: if a profile shows your own JavaScript keeping the event loop busy for tens of milliseconds or more, move that work to a worker. If the loop is mostly idle waiting for the network, workers will not make it faster. Compare this with [Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio) and [async and await in C#](/docs/programming-langauge/c-sharp/async-await), where one runtime schedules async work across a thread pool for you.

## Node.js worker_threads basics

`node:worker_threads` was added in Node.js v10.5.0, left the `--experimental-worker` flag in v11.7.0 and has been stable since v12.11.0. `new Worker(fileOrUrl, options)` starts a thread that runs a module. `workerData` is a start-up value, copied with the structured clone algorithm. `parentPort` is the worker's end of the message channel, and `worker.postMessage()` plus the `message` event are the parent's end. `isMainThread` tells one file which role it is playing.

This example computes a slow Fibonacci number in a worker while a timer proves the main thread is still free.

```js title="fib.mjs"
// fib.mjs: run with `node fib.mjs`
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

function fib(n) {
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
}

if (isMainThread) {
  const started = Date.now();
  const heartbeat = setInterval(() => {
    console.log(`main thread still responsive at ${Date.now() - started} ms`);
  }, 250);

  // The same file runs as the worker; workerData is cloned into it.
  const worker = new Worker(new URL(import.meta.url), { workerData: { n: 40 } });

  worker.on("message", (result) => {
    console.log(`fib(40) = ${result} after ${Date.now() - started} ms`);
  });
  worker.on("error", (err) => console.error("worker threw:", err.message));
  worker.on("exit", (code) => {
    clearInterval(heartbeat);
    console.log(`worker exited with code ${code}`);
  });
} else {
  parentPort.postMessage(fib(workerData.n));
}
```

Real output (timings vary by machine):

```text
main thread still responsive at 263 ms
main thread still responsive at 515 ms
fib(40) = 102334155 after 711 ms
worker exited with code 0
```

Gotchas:

- **Listen for `error` and `exit`.** An uncaught exception in the worker emits `error` on the `Worker` object and terminates the thread, and `exit` is always the last event. Without an `error` listener, the exception is rethrown in the main thread and can crash the process. `process.exit()` inside a worker stops only that thread.
- **`worker.terminate()` returns a Promise** (since v12.5.0) for the exit code. In my run it resolved to `1` for a running worker, but to `0` when called before the worker had come `online`, so do not use the exit code alone to detect a forced stop. A running worker keeps the process alive unless you call `worker.unref()`.
- Since v24.2.0 and v22.18.0, `Worker` implements `Symbol.asyncDispose`, so `await using worker = new Worker(...)` terminates it when the block ends. The `await using` syntax itself needs Node.js 24 or later (or TypeScript compiling it down); on Node.js 22 call `worker[Symbol.asyncDispose]()` yourself.

## Moving data: clone or transfer

`postMessage()` copies its argument with the structured clone algorithm. Plain objects, arrays, `Map`, `Set`, `Date`, typed arrays and errors survive. Functions, class prototypes and DOM nodes do not. Copying a 100 MB buffer costs time and doubles memory, so pass a **transfer list** instead: the `ArrayBuffer` moves to the other thread and becomes empty on the sender side.

```js title="transfer.mjs"
// transfer.mjs: run with `node transfer.mjs`
import { Worker, isMainThread, parentPort } from "node:worker_threads";

if (isMainThread) {
  const samples = new Float64Array(10_000_000).map((_, i) => i % 100);
  const worker = new Worker(new URL(import.meta.url));

  worker.once("message", ({ sum, samples: returned }) => {
    console.log(`sum = ${sum}, buffer back in main: ${returned.byteLength} bytes`);
  });

  // The second argument is the transfer list: the buffer moves, it is not copied.
  worker.postMessage(samples, [samples.buffer]);
  console.log(`after transfer, main sees ${samples.byteLength} bytes`);
} else {
  parentPort.once("message", (samples) => {
    let sum = 0;
    for (const value of samples) sum += value;
    parentPort.postMessage({ sum, samples }, [samples.buffer]);
  });
}
```

Real output:

```text
after transfer, main sees 0 bytes
sum = 495000000, buffer back in main: 80000000 bytes
```

Gotchas:

- Transferring a buffer detaches **every** view on it. Another `Uint8Array` over the same buffer reports length 0 afterwards.
- Node.js `Buffer` objects from `Buffer.from()` or `Buffer.allocUnsafe()` may sit in a shared internal pool. A small `Buffer.from("hello")` uses that pool. Putting a pooled buffer's `.buffer` in the transfer list throws `DataCloneError` (I got `Cannot transfer object of unsupported type` on v24.22.1), and if it were allowed it would move the whole shared pool, not just your bytes. Without a transfer list it is cloned, and the docs warn that the whole pool can be copied. Transfer only non-pooled memory from `Buffer.alloc()` or `new Uint8Array()`.

## A small worker pool

Starting a worker takes milliseconds and memory for a new engine instance. The Node.js docs recommend a pool of workers for repeated tasks, otherwise the start-up overhead can exceed the benefit. A pool keeps a fixed number of workers, queues tasks, hands each idle worker one task, and replaces workers that crash.

```js title="pool.mjs"
// pool.mjs: a minimal fixed-size worker pool
import { Worker } from "node:worker_threads";
import { availableParallelism } from "node:os";

export class WorkerPool {
  #file;
  #idle = [];
  #queue = [];
  #running = new Map(); // worker -> task
  #workers = new Set();
  #closing = false;

  constructor(file, size = availableParallelism()) {
    this.#file = file;
    for (let i = 0; i < size; i++) this.#spawn();
  }

  run(data) {
    return new Promise((resolve, reject) => {
      if (this.#closing) return reject(new Error("pool closed"));
      this.#queue.push({ data, resolve, reject });
      this.#dispatch();
    });
  }

  async close() {
    this.#closing = true;
    // Reject queued tasks; running tasks reject when their worker exits.
    for (const task of this.#queue.splice(0)) task.reject(new Error("pool closed"));
    await Promise.all([...this.#workers].map((worker) => worker.terminate()));
  }

  #spawn() {
    const worker = new Worker(this.#file);
    this.#workers.add(worker);

    worker.on("message", (result) => {
      this.#running.get(worker).resolve(result);
      this.#running.delete(worker);
      this.#idle.push(worker);
      this.#dispatch();
    });
    worker.on("error", (err) => {
      // An uncaught exception terminates the worker; 'exit' follows.
      this.#running.get(worker)?.reject(err);
      this.#running.delete(worker);
    });
    worker.on("exit", (code) => {
      this.#running.get(worker)?.reject(new Error(`worker exited with code ${code}`));
      this.#running.delete(worker);
      this.#workers.delete(worker);
      this.#idle = this.#idle.filter((w) => w !== worker);
      if (!this.#closing) {
        this.#spawn(); // replace the dead worker
        this.#dispatch();
      }
    });

    this.#idle.push(worker);
  }

  #dispatch() {
    while (this.#idle.length > 0 && this.#queue.length > 0) {
      const worker = this.#idle.pop();
      const task = this.#queue.shift();
      this.#running.set(worker, task);
      worker.postMessage(task.data);
    }
  }
}
```

```js title="prime-task.mjs"
// prime-task.mjs: the code each pool worker runs
import { parentPort } from "node:worker_threads";

function countPrimes(limit) {
  let count = 0;
  for (let n = 2; n < limit; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        prime = false;
        break;
      }
    }
    if (prime) count++;
  }
  return count;
}

parentPort.on("message", (limit) => {
  if (!Number.isInteger(limit) || limit < 2) {
    throw new RangeError(`invalid limit: ${limit}`);
  }
  parentPort.postMessage({ limit, count: countPrimes(limit) });
});
```

```js title="main-pool.mjs"
// main-pool.mjs: run with `node main-pool.mjs`
import { WorkerPool } from "./pool.mjs";

const pool = new WorkerPool(new URL("./prime-task.mjs", import.meta.url), 4);
const limits = [3_000_000, -1, 2_000_000, 1_000_000];

const started = Date.now();
const results = await Promise.allSettled(limits.map((limit) => pool.run(limit)));
for (const r of results) {
  console.log(
    r.status === "fulfilled"
      ? `primes below ${r.value.limit}: ${r.value.count}`
      : `task failed: ${r.reason.message}`,
  );
}
console.log(`all tasks settled in ${Date.now() - started} ms`);
await pool.close();
```

Real output with the three files in one folder:

```text
primes below 3000000: 216816
task failed: invalid limit: -1
primes below 2000000: 148933
primes below 1000000: 78498
all tasks settled in 440 ms
```

The `-1` task throws inside the worker; the pool rejects that one promise, starts a replacement worker and finishes the rest. Gotchas:

- Size the pool with `os.availableParallelism()` (added in v19.4.0 and v18.14.0), not `os.cpus().length`, and leave a core for the main thread on busy servers.
- Keep the queue bounded in production; this sketch accepts unlimited tasks, so a burst can use unlimited memory. Consider an established pool library, and see the `AsyncResource` worker pool example that the Node.js `worker_threads` docs point to for correct async stack traces.
- The `exit` handler respawns without a limit, so a worker that crashes at startup (a syntax error or a missing import in the task file) causes an endless respawn loop. Add a retry limit or backoff before you rely on it.
- `close()` rejects queued tasks with `pool closed`, running tasks reject with the worker's exit code, and `run()` after `close()` rejects at once, so no promise is left pending.

## Shared memory: SharedArrayBuffer and Atomics

Messages copy or move data. A `SharedArrayBuffer` is different: every thread that receives it sees **the same memory**, so writes are visible everywhere without messages. Shared memory brings data races back, so use `Atomics` for every read-modify-write. `Atomics.wait` puts a thread to sleep while a slot still holds an expected value, and `Atomics.notify` wakes the sleepers. Because `wait` checks the value first, a notification that arrives early is never lost: `wait` returns `"not-equal"` at once. In this example workers sleep at a start gate, the main thread opens it, every worker bumps two counters a million times, and the main thread waits for them with the non-blocking `Atomics.waitAsync`.

```js title="atomics.mjs"
// atomics.mjs: run with `node atomics.mjs`
import { Worker, isMainThread, workerData } from "node:worker_threads";

const WORKERS = 4;
const ITERATIONS = 1_000_000;
const START = 0; // start gate: 0 = closed, 1 = open
const DONE = 1; // number of finished workers
const ATOMIC = 2; // counter updated with Atomics.add
const PLAIN = 3; // counter updated with ++

if (isMainThread) {
  const shared = new Int32Array(new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT));
  for (let i = 0; i < WORKERS; i++) {
    const worker = new Worker(new URL(import.meta.url), { workerData: shared.buffer });
    worker.on("error", (err) => {
      console.error("worker threw:", err);
      process.exit(1);
    });
  }

  setTimeout(() => {
    Atomics.store(shared, START, 1); // open the gate
    console.log(`main: notify woke ${Atomics.notify(shared, START)} worker(s)`);
  }, 500);

  // waitAsync does not block the main thread; it settles when DONE changes.
  let done;
  while ((done = Atomics.load(shared, DONE)) < WORKERS) {
    await Atomics.waitAsync(shared, DONE, done).value;
  }
  console.log(`expected:      ${WORKERS * ITERATIONS}`);
  console.log(`Atomics.add:   ${Atomics.load(shared, ATOMIC)}`);
  console.log(`plain counter: ${shared[PLAIN]}`);
} else {
  // The SharedArrayBuffer is shared, not copied: all threads see the same memory.
  const shared = new Int32Array(workerData);
  Atomics.wait(shared, START, 0); // sleep while the gate is still 0
  for (let i = 0; i < ITERATIONS; i++) {
    Atomics.add(shared, ATOMIC, 1); // indivisible read-modify-write
    shared[PLAIN]++; // read, add, write: updates from other threads get lost
  }
  Atomics.add(shared, DONE, 1);
  Atomics.notify(shared, DONE);
}
```

Real output from two runs (the plain counter changes every run):

```text
main: notify woke 4 worker(s)
expected:      4000000
Atomics.add:   4000000
plain counter: 2507958
```

The second run printed `plain counter: 2512679`. Gotchas:

- `Atomics.wait` works only on an `Int32Array` or `BigInt64Array` over a `SharedArrayBuffer`. It blocks the whole thread, so never call it on a Node.js main thread that serves requests; browsers do not allow it on the main thread at all. Use `Atomics.waitAsync` there, which MDN lists as Baseline 2025 (newly available since November 2025).
- Shared memory holds numbers only. To share objects you design a binary layout yourself, which is why message passing is the better default.

## Browser Web Workers

A dedicated Web Worker is the browser equivalent of a Node.js worker. Use a **module worker** (`type: "module"`) so the worker can use `import` like the rest of your code. Writing the path as `new URL("./worker.js", import.meta.url)` resolves it relative to the current module. Vite and webpack 5 both document this pattern for bundling the worker file, as long as `new URL(...)` is written inline inside `new Worker(...)` rather than stored in a variable first.

```html title="index.html"
<!doctype html>
<button id="run">Count primes</button>
<output id="output"></output>
<script type="module" src="./main.js"></script>
```

```js title="main.js"
// main.js
const output = document.querySelector("#output");
const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

worker.addEventListener("message", ({ data }) => {
  output.textContent = `${data.count} primes in ${data.ms} ms`;
});
worker.addEventListener("error", (event) => {
  output.textContent = `worker error: ${event.message ?? "failed to load worker"}`;
});

document.querySelector("#run").addEventListener("click", () => {
  output.textContent = "working...";
  worker.postMessage(5_000_000); // the page stays responsive meanwhile
});

console.log("crossOriginIsolated:", self.crossOriginIsolated);
console.log("SharedArrayBuffer exposed:", typeof SharedArrayBuffer === "function");
```

```js title="worker.js"
// worker.js: a module worker, so static imports work
import { countPrimes } from "./primes.js";

self.addEventListener("message", (event) => {
  const started = performance.now();
  const count = countPrimes(event.data);
  self.postMessage({ count, ms: Math.round(performance.now() - started) });
});
```

```js title="primes.js"
// primes.js
export function countPrimes(limit) {
  let count = 0;
  for (let n = 2; n < limit; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        prime = false;
        break;
      }
    }
    if (prime) count++;
  }
  return count;
}
```

Serve the folder over HTTP (any static file server works) rather than opening it from `file://`, where browsers restrict module scripts and workers, then click the button. This example was **not executed in a browser** for this page; I only checked that the scripts parse with `node --check` and that `countPrimes(5_000_000)` returns 348513 in Node.js.

### Cross-origin isolation for SharedArrayBuffer

After the Spectre attacks, browsers disabled shared memory and brought it back only for **cross-origin isolated** pages (Chrome made this mandatory in Chrome 92 on desktop and Chrome 88 on Android). The page must be in a secure context (HTTPS or localhost) and served with:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

`Cross-Origin-Embedder-Policy: credentialless` is also accepted in Chromium browsers and Firefox, but Safari does not support it, so use `require-corp` if Safari users need `SharedArrayBuffer`. Check `self.crossOriginIsolated` at run time: when it is false, the global `SharedArrayBuffer` constructor is hidden and posting one throws. The catch is that `require-corp` blocks cross-origin images, scripts and iframes that do not opt in with CORS or `Cross-Origin-Resource-Policy`, and `same-origin` COOP cuts the `window.opener` link to cross-origin pop-ups, so test any pop-up based sign-in. Plain `postMessage` with transfers needs none of this.

## Node.js alternatives: child_process and cluster

Workers are threads inside one process. Node.js also offers whole processes. `child_process.fork()` starts a new Node.js process with an IPC channel: use it to isolate untrusted or crash-prone code, or code that needs its own `process` (working directory, user, memory limit), while `spawn()` and `execFile()` run other programs such as `ffmpeg`. `cluster` forks several copies of the same server that share one listening port, and the Node.js docs point to `worker_threads` when process isolation is not needed.

## Which tool when

| Need | Tool | Memory sharing | Isolation | Start-up cost |
| --- | --- | --- | --- | --- |
| CPU-heavy JavaScript in a Node.js service | `worker_threads` with a pool | Transfer `ArrayBuffer`, share `SharedArrayBuffer` | Separate heap, same process | Low (milliseconds) |
| Keep a web page responsive during heavy work | Dedicated module Web Worker | Transfer; `SharedArrayBuffer` only when cross-origin isolated | Separate global scope, no DOM | Low |
| Run another program or untrusted code | `child_process` | None, messages or stdio only | Full process | Higher (new process) |
| Use every core for an HTTP server | `cluster`, or several containers behind a load balancer | None | Full process | Higher |
| Many concurrent network or database calls | Plain `async` / `await` on the main thread | Not applicable | Not applicable | None |

## Common pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| A new worker per request | Latency and memory grow under load | Reuse workers through a pool |
| Posting large objects without a transfer list | Long pauses while data is cloned, double memory | Transfer `ArrayBuffer`s, or send only IDs and let the worker load data |
| No `error` / `exit` handlers | Promises that never settle, or a crashed process | Handle both and reject the pending task |
| Plain `++` on shared memory | Totals that are too low and change every run | `Atomics.add` and friends |
| `Atomics.wait` on a busy main thread | The whole event loop freezes | Wait only in workers, or use `Atomics.waitAsync` |
| `SharedArrayBuffer` is undefined in the browser | `ReferenceError` in production | Serve COOP and COEP headers and check `crossOriginIsolated` |

## References

- [Worker threads - Node.js docs](https://nodejs.org/api/worker_threads.html)
- [Child process - Node.js docs](https://nodejs.org/api/child_process.html)
- [Cluster - Node.js docs](https://nodejs.org/api/cluster.html)
- [OS: os.availableParallelism() - Node.js docs](https://nodejs.org/api/os.html)
- [Don't Block the Event Loop (or the Worker Pool) - Node.js](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop)
- [Using Web Workers - MDN](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers)
- [Worker() constructor - MDN](https://developer.mozilla.org/en-US/docs/Web/API/Worker/Worker)
- [SharedArrayBuffer - MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer)
- [Atomics.wait() - MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Atomics/wait)
- [Atomics.waitAsync() - MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Atomics/waitAsync)
- [Web workers - HTML Living Standard](https://html.spec.whatwg.org/multipage/workers.html)
- [Structured Data (SharedArrayBuffer and Atomics) - ECMAScript specification](https://tc39.es/ecma262/multipage/structured-data.html)
- [Making your website cross-origin isolated using COOP and COEP - web.dev](https://web.dev/articles/coop-coep)
- [SharedArrayBuffer updates in Android Chrome 88 and Desktop Chrome 92 - Chrome for Developers](https://developer.chrome.com/blog/enabling-shared-array-buffer)
- [Features: Web Workers - Vite](https://vite.dev/guide/features)
- [Web Workers - webpack](https://webpack.js.org/guides/web-workers/)
