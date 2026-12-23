---
sidebar_position: 2
description: 用 Node.js worker_threads 及 Web Workers 平行執行 CPU 密集的 JavaScript：訊息、轉移、worker pool，以及 SharedArrayBuffer 配合 Atomics。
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

# JavaScript 多執行緒

JavaScript 程式碼在每個 event loop 上只用一條執行緒。對大部分伺服器和網頁而言這已經足夠，因為 I/O 是非同步的，等待都在你的程式碼以外發生。但當你自己的程式碼要長時間運算，例如解析巨型檔案、縮放圖片、雜湊、壓縮、模擬，一條執行緒就不夠用。這時你需要更多執行緒，而在 JavaScript 裏即是 **workers**：伺服器端用 Node.js `worker_threads`，瀏覽器用 Web Workers。

於 2026 年 12 月核對。Node.js 範例在 Windows 上以 Node.js v24.22.1 實際執行；API 細節對照 Node.js v26.15.1 文件及 MDN。瀏覽器範例未有為本頁實際執行。

## 為何只有一條執行緒，以及何時多執行緒有幫助

每個 event loop 一次只執行一個 callback，並且執行到完為止。callback 返回之前，同一個 loop 上的其他東西都不會執行。一個 worker 是另一個獨立的 event loop，在自己的 OS 執行緒上擁有自己的 JavaScript 引擎實例（自己的 heap 和全域物件）。Workers 之間不共用變數；它們靠傳送訊息溝通，亦可選擇共用原始記憶體。

| 工作類型 | Workers 有幫助嗎？ | 原因 |
| --- | --- | --- |
| CPU 密集的 JavaScript（解析、以 JS 實作的加密、圖像運算） | 有 | 工作在其他核心上平行執行，主 loop 保持流暢 |
| I/O 密集（HTTP 呼叫、資料庫查詢、讀檔） | 甚少 | Node.js 本身已非同步處理 I/O；Node.js 文件指出內建的非同步 I/O 比 workers 更有效率 |
| 大量細小、短暫的工作 | 沒有 | 建立 worker 和複製訊息的成本比工作本身更高 |
| Node.js 中的阻塞原生呼叫（`fs`、`crypto.pbkdf2`、`zlib`） | 通常毋須 | 它們的非同步版本已經在 libuv thread pool 上執行 |

經驗法則：如果 profile 顯示你自己的 JavaScript 令 event loop 持續忙碌數十毫秒或以上，就把該工作搬到 worker。如果 loop 大部分時間都閒着等網絡，workers 不會令它更快。可以對照 [Async Rust with Tokio](/docs/programming-langauge/rust/async-tokio) 和 [async and await in C#](/docs/programming-langauge/c-sharp/async-await)，在那裏由同一個 runtime 替你把非同步工作分配到 thread pool。

## Node.js worker_threads 基礎

`node:worker_threads` 在 Node.js v10.5.0 加入，於 v11.7.0 毋須再加 `--experimental-worker` 旗標，並自 v12.11.0 起成為穩定 API。`new Worker(fileOrUrl, options)` 會啟動一條執行模組的執行緒。`workerData` 是啟動時傳入的值，以 structured clone 演算法複製。`parentPort` 是 worker 一方的訊息通道端點，而 `worker.postMessage()` 加上 `message` 事件則是父方的端點。`isMainThread` 讓同一個檔案知道自己正在扮演哪個角色。

這個範例在 worker 中計算一個很慢的 Fibonacci 數，同時用計時器證明主執行緒仍然空閒。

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

實際輸出（時間因機器而異）：

```text
main thread still responsive at 263 ms
main thread still responsive at 515 ms
fib(40) = 102334155 after 711 ms
worker exited with code 0
```

注意事項：

- **要監聽 `error` 和 `exit`。** Worker 中未被捕捉的例外會在 `Worker` 物件上觸發 `error` 並終止該執行緒，而 `exit` 永遠是最後一個事件。如果沒有 `error` listener，例外會在主執行緒重新拋出，可能令整個程序崩潰。在 worker 內呼叫 `process.exit()` 只會停止該執行緒。
- **`worker.terminate()` 會回傳一個 Promise**（自 v12.5.0 起），內含 exit code。在我的測試中，對執行中的 worker 它解析為 `1`，但若在 worker 進入 `online` 之前呼叫則解析為 `0`，所以不要單靠 exit code 判斷是否被強制停止。執行中的 worker 會令程序保持運行，除非你呼叫 `worker.unref()`。
- 自 v24.2.0 及 v22.18.0 起，`Worker` 實作了 `Symbol.asyncDispose`，所以 `await using worker = new Worker(...)` 會在區塊結束時終止它。不過 `await using` 語法本身要 Node.js 24 或以上（或由 TypeScript 編譯轉換）；在 Node.js 22 上要自行呼叫 `worker[Symbol.asyncDispose]()`。

## 搬動資料：複製還是轉移

`postMessage()` 以 structured clone 演算法複製參數。普通物件、陣列、`Map`、`Set`、`Date`、typed array 和 error 都可以保留，但函式、class prototype 和 DOM 節點不行。複製一個 100 MB 的 buffer 既花時間又令記憶體加倍，所以應改為傳入 **transfer list**：`ArrayBuffer` 會搬到另一條執行緒，傳送方那邊則變成空的。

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

實際輸出：

```text
after transfer, main sees 0 bytes
sum = 495000000, buffer back in main: 80000000 bytes
```

注意事項：

- 轉移一個 buffer 會令它上面的**所有** view 失效。同一個 buffer 上的另一個 `Uint8Array` 之後長度會變成 0。
- 由 `Buffer.from()` 或 `Buffer.allocUnsafe()` 產生的 Node.js `Buffer` 物件可能位於共用的內部 pool。細小的 `Buffer.from("hello")` 就會用到這個 pool。把 pool 中 buffer 的 `.buffer` 放進 transfer list 會拋出 `DataCloneError`（我在 v24.22.1 上得到 `Cannot transfer object of unsupported type`），而即使容許，搬走的也會是整個共用 pool，而不只是你的資料。沒有 transfer list 時它會被複製，而文件警告整個 pool 都可能被複製。只轉移由 `Buffer.alloc()` 或 `new Uint8Array()` 分配、不屬於 pool 的記憶體。

## 小型 worker pool

啟動一個 worker 要花數毫秒，並要為新的引擎實例分配記憶體。Node.js 文件建議重複性工作使用 worker pool，否則啟動成本可能超過得益。Pool 會維持固定數量的 workers、把工作排隊、每次交一個工作給閒置的 worker，並替換崩潰的 worker。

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

三個檔案放在同一個資料夾時的實際輸出：

```text
primes below 3000000: 216816
task failed: invalid limit: -1
primes below 2000000: 148933
primes below 1000000: 78498
all tasks settled in 440 ms
```

`-1` 這個工作在 worker 內拋出例外；pool 只 reject 該 promise，啟動一個替代 worker，並完成其餘工作。注意事項：

- 用 `os.availableParallelism()`（於 v19.4.0 及 v18.14.0 加入）而不是 `os.cpus().length` 決定 pool 大小，在繁忙的伺服器上要為主執行緒留一個核心。
- 在正式環境要限制佇列長度；這個草稿接受無限數量的工作，所以突發流量可以用盡記憶體。可考慮成熟的 pool 函式庫，並參考 Node.js `worker_threads` 文件所指向的 `AsyncResource` worker pool 範例，以取得正確的非同步 stack trace。
- `exit` handler 重新啟動 worker 時沒有次數上限，所以一個在啟動時就崩潰的 worker（例如工作檔案有語法錯誤或 import 失敗）會造成無止境的重啟循環。正式使用前要加上重試上限或 backoff。
- `close()` 會以 `pool closed` reject 排隊中的工作，執行中的工作則以 worker 的 exit code reject，而 `close()` 之後呼叫 `run()` 會即時 reject，所以不會留下永遠未完成的 promise。

## 共用記憶體：SharedArrayBuffer 與 Atomics

訊息會複製或搬動資料。`SharedArrayBuffer` 則不同：每條收到它的執行緒看到的都是**同一塊記憶體**，所以寫入毋須訊息就對所有執行緒可見。共用記憶體會帶回 data race，所以每個讀取、修改、寫入的動作都要用 `Atomics`。`Atomics.wait` 會在某個位置仍然是預期值時令執行緒休眠，而 `Atomics.notify` 會喚醒休眠中的執行緒。由於 `wait` 會先檢查數值，提早到達的通知永遠不會遺失：`wait` 會即時回傳 `"not-equal"`。在這個範例中，workers 在起步閘前休眠，主執行緒打開閘門，每個 worker 把兩個計數器各加一百萬次，主執行緒則以不阻塞的 `Atomics.waitAsync` 等待它們完成。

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

兩次執行的實際輸出（普通計數器每次都不同）：

```text
main: notify woke 4 worker(s)
expected:      4000000
Atomics.add:   4000000
plain counter: 2507958
```

第二次執行印出 `plain counter: 2512679`。注意事項：

- `Atomics.wait` 只能用於建立在 `SharedArrayBuffer` 上的 `Int32Array` 或 `BigInt64Array`。它會阻塞整條執行緒，所以切勿在負責處理請求的 Node.js 主執行緒上呼叫；瀏覽器更完全不容許在主執行緒上使用。這些情況請改用 `Atomics.waitAsync`，MDN 將它列為 Baseline 2025（自 2025 年 11 月起新近可用）。
- 共用記憶體只能存放數字。要共用物件就得自行設計二進位格式，這正是訊息傳遞較適合作為預設做法的原因。

## 瀏覽器 Web Workers

Dedicated Web Worker 是瀏覽器中相當於 Node.js worker 的東西。使用 **module worker**（`type: "module"`），讓 worker 可以像其他程式碼一樣使用 `import`。把路徑寫成 `new URL("./worker.js", import.meta.url)` 會以目前模組為基準解析路徑。Vite 和 webpack 5 都有記載以此寫法打包 worker 檔案，前提是 `new URL(...)` 直接寫在 `new Worker(...)` 之內，而不是先存入變數。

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

用 HTTP 提供這個資料夾（任何靜態檔案伺服器都可以），不要從 `file://` 直接開啟，因為瀏覽器會限制 `file://` 下的 module script 和 workers，然後按下按鈕。這個範例**未有在瀏覽器中執行**；我只確認了各 script 能通過 `node --check` 的語法檢查，以及 `countPrimes(5_000_000)` 在 Node.js 中回傳 348513。

### SharedArrayBuffer 所需的跨來源隔離

Spectre 攻擊之後，瀏覽器停用了共用記憶體，之後只為**跨來源隔離（cross-origin isolated）**的頁面重新開放（Chrome 在桌面版 Chrome 92 及 Android 版 Chrome 88 起強制要求）。頁面必須處於安全環境（HTTPS 或 localhost），並以下列標頭提供：

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

Chromium 系瀏覽器及 Firefox 亦接受 `Cross-Origin-Embedder-Policy: credentialless`，但 Safari 不支援，所以如果 Safari 用戶需要 `SharedArrayBuffer`，請用 `require-corp`。在執行時檢查 `self.crossOriginIsolated`：若為 false，全域的 `SharedArrayBuffer` 建構子會被隱藏，而傳送它會拋出例外。代價是 `require-corp` 會封鎖沒有以 CORS 或 `Cross-Origin-Resource-Policy` 表明許可的跨來源圖片、script 和 iframe，而 `same-origin` 的 COOP 會切斷與跨來源彈出視窗之間的 `window.opener` 連結，所以要測試任何以彈出視窗進行的登入流程。只用 `postMessage` 加轉移則完全毋須這些設定。

## Node.js 的替代方案：child_process 與 cluster

Workers 是同一個程序內的執行緒。Node.js 亦提供完整的程序。`child_process.fork()` 會啟動一個附帶 IPC 通道的新 Node.js 程序：用它隔離不受信任或容易崩潰的程式碼，或需要自己 `process`（工作目錄、使用者、記憶體上限）的程式碼；而 `spawn()` 和 `execFile()` 則用來執行 `ffmpeg` 等其他程式。`cluster` 會 fork 同一個伺服器的多個副本，共用同一個監聽埠，而 Node.js 文件指出，不需要程序隔離時應改用 `worker_threads`。

## 何時用哪個工具

| 需要 | 工具 | 記憶體共用 | 隔離程度 | 啟動成本 |
| --- | --- | --- | --- | --- |
| Node.js 服務中 CPU 繁重的 JavaScript | `worker_threads` 配合 pool | 轉移 `ArrayBuffer`、共用 `SharedArrayBuffer` | 獨立 heap，同一程序 | 低（毫秒級） |
| 繁重工作期間保持網頁流暢 | Dedicated module Web Worker | 轉移；只有跨來源隔離時才可用 `SharedArrayBuffer` | 獨立全域範圍，沒有 DOM | 低 |
| 執行其他程式或不受信任的程式碼 | `child_process` | 沒有，只能用訊息或 stdio | 完整程序 | 較高（新程序） |
| HTTP 伺服器用盡所有核心 | `cluster`，或在 load balancer 後放多個容器 | 沒有 | 完整程序 | 較高 |
| 大量並行的網絡或資料庫呼叫 | 在主執行緒上直接用 `async` / `await` | 不適用 | 不適用 | 沒有 |

## 常見陷阱

| 陷阱 | 症狀 | 解決方法 |
| --- | --- | --- |
| 每個請求開一個新 worker | 負載下延遲和記憶體不斷上升 | 透過 pool 重用 workers |
| 傳送大型物件時沒有 transfer list | 複製資料期間長時間停頓，記憶體加倍 | 轉移 `ArrayBuffer`，或只傳 ID 讓 worker 自行載入資料 |
| 沒有 `error` / `exit` handler | Promise 永遠不會完成，或程序崩潰 | 兩者都要處理，並 reject 待處理的工作 |
| 在共用記憶體上直接用 `++` | 總數偏低且每次執行都不同 | 使用 `Atomics.add` 等函式 |
| 在繁忙的主執行緒上用 `Atomics.wait` | 整個 event loop 凍結 | 只在 workers 中等待，或改用 `Atomics.waitAsync` |
| 瀏覽器中 `SharedArrayBuffer` 未定義 | 正式環境出現 `ReferenceError` | 提供 COOP 和 COEP 標頭，並檢查 `crossOriginIsolated` |

## 參考資料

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
