---
sidebar_position: 9
description: 用 threading、ThreadPoolExecutor、鎖和佇列在 Python 做多執行緒，了解 GIL 會阻擋和不會阻擋甚麼，以及 free-threaded CPython 3.14+ 帶來的改變。
author: ShigureDD
tags:
  - Python
  - Performance
keywords:
  - python multithreading
  - python gil
  - threadpoolexecutor
  - free-threaded python
  - python3.14t
  - pep 703
  - pep 779
last_update:
  date: 2026/12/24 GMT+8
  author: ShigureDD
---

# Python 多執行緒

Python 的執行緒共用同一個進程和同一片記憶體。在預設的 CPython 版本中，全域解釋器鎖（GIL）只容許一個執行緒同時執行 Python bytecode，所以執行緒可以加快等待（網絡、磁碟、子進程），但加快不了純 Python 的運算。Python 3.13 加入了一個沒有 GIL 的獨立 free-threaded 版本，到 3.14 這個版本獲得正式支援，不過仍然不是預設。本頁介紹標準庫工具、真正需要用到的同步原語，以及如何在執行緒、進程和 asyncio 之間作出選擇。內容已於 2026 年 12 月按 Python 3.15.3 官方文件核對。

## GIL：會阻擋甚麼，不會阻擋甚麼

GIL 是 CPython 內部的一把鎖，令物件模型（引用計數、`dict`、`list`）毋須細粒度的鎖也能保持安全。各執行緒輪流持有它。

- **會阻擋：** CPU 密集的純 Python 程式碼。四個執行緒各自跑一個 Python 迴圈，所需時間和一個執行緒包辦全部工作差不多。
- **不會阻擋：** 阻塞式 I/O。執行緒等待 socket、檔案、`time.sleep()` 或子進程時，GIL 一定會被釋放。
- **不會阻擋：** 會釋放 GIL 的 C 程式碼。`hashlib` 一次雜湊超過 2047 bytes 時會釋放 GIL，壓縮模組和不少第三方 C 擴充在處理繁重工作時也會這樣做。

先在普通版本執行以下程式，再在 free-threaded 版本執行：

```python
import sys
import threading
import time


def cpu_task(n: int) -> int:
    total = 0
    for i in range(n):
        total += i * i
    return total


def io_task(seconds: float) -> None:
    time.sleep(seconds)  # releases the GIL while waiting


def run_threads(target, args, count: int) -> float:
    threads = [threading.Thread(target=target, args=args) for _ in range(count)]
    start = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return time.perf_counter() - start


def main() -> None:
    gil = getattr(sys, "_is_gil_enabled", lambda: True)()
    print(f"Python {sys.version.split()[0]}, GIL enabled: {gil}")
    print(f"CPU, 1 thread x 20M: {run_threads(cpu_task, (20_000_000,), 1):.2f}s")
    print(f"CPU, 4 threads x 5M: {run_threads(cpu_task, (5_000_000,), 4):.2f}s")
    print(f"I/O, 4 threads x 1s: {run_threads(io_task, (1.0,), 4):.2f}s")


if __name__ == "__main__":
    main()
```

有 GIL 時，兩行 CPU 結果的時間應該差不多，而 4 個在睡眠的執行緒大約 1 秒就完成，而不是 4 秒。在至少有 4 個空閒核心的 free-threaded 版本上，4 個 CPU 密集執行緒也會並行執行。

注意事項：GIL 並不會令你的程式碼變得執行緒安全。`counter += 1` 是讀取、相加和寫入三個步驟，中間可能有另一個執行緒插入執行，所以要用鎖。3.13 之前並沒有 `sys._is_gil_enabled()`，因此要用 `getattr` 作後備；底線表示它是 CPython 專屬的。

## 執行緒：Thread、daemon 與 join

少量長時間運行的工作，例如輪詢器、心跳、佇列 worker，適合直接用 `threading.Thread`。如果是「對大量輸入執行同一個函數」，就用執行緒池（見下一節）。

```python
import threading
import time


def download(name: str, seconds: float, results: dict[str, str]) -> None:
    time.sleep(seconds)  # stand-in for a network call
    results[name] = f"{name} done in {seconds:.1f}s"


def heartbeat(stop: threading.Event) -> None:
    while not stop.wait(0.5):  # returns True as soon as stop is set
        print("heartbeat")


def main() -> None:
    results: dict[str, str] = {}
    stop = threading.Event()
    beat = threading.Thread(target=heartbeat, args=(stop,), daemon=True)
    beat.start()

    workers = [
        threading.Thread(target=download, args=(f"file-{i}", 0.5 + i * 0.3, results), name=f"dl-{i}")
        for i in range(3)
    ]
    for w in workers:
        w.start()
    for w in workers:
        w.join(timeout=5)
        if w.is_alive():
            print(f"{w.name} is still running")

    stop.set()  # ask the heartbeat to finish cleanly
    beat.join()
    print(results)


if __name__ == "__main__":
    main()
```

注意事項：

- 要呼叫 `start()`，而不是 `run()`，後者會在目前的執行緒執行。`args` 接受 tuple（或 list）；只有一個項目的 tuple 需要加上結尾逗號，即 `args=(stop,)`。`join(timeout=...)` 永遠回傳 `None`，所以要用 `is_alive()` 判斷是否逾時。
- 執行緒內的例外不會傳到呼叫者。它會交給 `threading.excepthook`，印出 traceback，然後該執行緒結束。
- Daemon 執行緒在程式關閉時會被突然終止，檔案和交易可能來不及清理。想優雅地停止，就用非 daemon 執行緒配合 `Event`。上面心跳例子中的 `daemon=True` 只是後備保險，以防 `main()` 提早結束；真正負責關閉的是 `Event`。Python 沒有強行終止執行緒的 API。

## ThreadPoolExecutor：map、submit 與 as_completed

`concurrent.futures.ThreadPoolExecutor` 會重用一組固定的 worker 執行緒，並回傳持有結果或例外的 `Future` 物件。配合 Requests 或同步資料庫驅動程式等同步函式庫進行 I/O 密集的分派工作時，它是合適的預設選擇。需要按輸入次序取得結果，而一個失敗可以中止整批時，用 `map`。想按完成次序處理結果並逐一處理失敗時，用 `submit` 加 `as_completed`。

```python
import random
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

URLS = [f"https://example.com/item/{i}" for i in range(8)]


def fetch(url: str) -> int:
    time.sleep(random.uniform(0.1, 0.5))  # pretend network latency
    if url.endswith("/5"):
        raise ConnectionError(f"failed: {url}")
    return len(url)


def main() -> None:
    with ThreadPoolExecutor(max_workers=4, thread_name_prefix="fetch") as pool:
        # map: results in input order; a worker exception is raised while iterating
        print("map:", list(pool.map(fetch, URLS[:5])))

        # submit + as_completed: handle each result as soon as it is ready
        futures = {pool.submit(fetch, url): url for url in URLS}
        for future in as_completed(futures):
            url = futures[future]
            try:
                print(f"{url} -> {future.result()}")
            except ConnectionError as exc:
                print(f"{url} failed: {exc}")


if __name__ == "__main__":
    main()
```

注意事項：

- `map` 會預先收集全部輸入。輸入非常龐大時，可傳入 `buffersize=`（3.14 加入）或分批 submit。
- 自 3.13 起，預設 `max_workers` 是 `min(32, (os.process_cpu_count() or 1) + 4)`（3.8 至 3.12 用的是 `os.cpu_count()`）。做 I/O 工作時，應設定為遠端能承受的數量。
- 離開 `with` 區塊時會等待所有排隊中的工作。`pool.shutdown(cancel_futures=True)` 會丟棄尚未開始的工作。
- 一個工作若等待同一個執行緒池中另一個 future 的結果，當所有 worker 都在等待時便會死鎖。`future.result()` 會重新拋出 worker 的例外；沒有檢查的 future 會把例外藏起來。

## 同步原語

`Lock`、`RLock`、`Condition` 和 `Semaphore` 都支援 `with`，即使拋出例外也會釋放；應優先使用它，而不是手動 `acquire()` 和 `release()`。`Event`（一次性的旗標，例如「立即停止」）已在上面的心跳例子中示範。

### Lock 與 RLock

`Lock` 用來保護共用值或多步驟的更新。它只能被持有一次；同一個執行緒再次取得它會死鎖。`RLock` 會按擁有它的執行緒計算取得次數，所以一個加了鎖的方法可以呼叫另一個加了鎖的方法。

```python
import threading


class Account:
    def __init__(self) -> None:
        self.balance = 0
        self._lock = threading.RLock()

    def add(self, amount: int) -> None:
        with self._lock:
            self.balance += amount

    def deposit_with_fee(self, amount: int, fee: int) -> None:
        with self._lock:      # outer acquire
            self.add(amount)  # inner acquire by the same thread: fine with RLock
            self.add(-fee)    # a plain Lock would deadlock on the first inner call


def main() -> None:
    account = Account()
    threads = [threading.Thread(target=account.deposit_with_fee, args=(100, 1)) for _ in range(50)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    print(account.balance)  # always 4950


if __name__ == "__main__":
    main()
```

注意事項：臨界區要盡量短，持有鎖時切勿進行網絡呼叫。程式碼需要兩把鎖時，永遠以相同次序取得，否則兩個執行緒可能各持一把，然後永遠互相等待。

### Condition

`Condition` 用於「等到共用狀態變成某個樣子」。`wait_for()` 每次被喚醒後都會重新檢查條件，可以應付虛假喚醒以及等待者之間的競爭。

```python
import threading
import time

stock = 0
cond = threading.Condition()


def take(n: int, who: str) -> None:
    global stock
    with cond:
        cond.wait_for(lambda: stock >= n)
        stock -= n
        print(f"{who} took {n}, left {stock}")


def main() -> None:
    global stock
    buyers = [threading.Thread(target=take, args=(2, f"buyer-{i}")) for i in range(3)]
    for b in buyers:
        b.start()
    for _ in range(3):
        time.sleep(0.2)
        with cond:
            stock += 2
            cond.notify_all()
    for b in buyers:
        b.join()


if __name__ == "__main__":
    main()
```

注意事項：只可在持有 condition 時呼叫 `wait()` 和 `notify()`。在任何人開始等待之前發出的通知會遺失，所以條件檢查十分重要。

### Semaphore

Semaphore 用來限制工作中某一部分的並行數量，例如 10 個 worker 執行緒之間最多只用 3 條資料庫連線。`BoundedSemaphore` 在釋放次數多於取得次數時會拋出 `ValueError`，可以及早發現錯誤。如果整個工作都需要該資源，用 `max_workers=3` 的執行緒池會比 semaphore 簡單。

```python
import threading
import time
from concurrent.futures import ThreadPoolExecutor

db_slots = threading.BoundedSemaphore(3)  # at most 3 concurrent "connections"


def query(i: int) -> str:
    time.sleep(0.1)  # work that does not need the database
    with db_slots:
        time.sleep(0.3)  # pretend database work
        return f"query {i} done by {threading.current_thread().name}"


def main() -> None:
    with ThreadPoolExecutor(max_workers=10) as pool:
        for line in pool.map(query, range(10)):
            print(line)


if __name__ == "__main__":
    main()
```

### queue.Queue 生產者與消費者

透過 `queue.Queue` 傳遞項目，比共用可變物件安全。有上限的佇列（`maxsize`）提供背壓，因為佇列滿了時 `put()` 會阻塞。`Queue.shutdown()` 和 `queue.ShutDown` 於 3.13 加入。

```python
import queue
import threading


def consumer(q: queue.Queue[int], name: str, results: list[str]) -> None:
    while True:
        try:
            item = q.get()
        except queue.ShutDown:  # raised once the queue is shut down and empty
            return
        try:
            results.append(f"{name}:{item * item}")
        finally:
            q.task_done()


def main() -> None:
    q: queue.Queue[int] = queue.Queue(maxsize=5)
    results: list[str] = []
    consumers = [threading.Thread(target=consumer, args=(q, f"c{i}", results)) for i in range(3)]
    for c in consumers:
        c.start()

    for i in range(20):
        q.put(i)  # the producer blocks while the queue is full
    q.join()      # wait until every item has been marked done
    q.shutdown()  # wake idle consumers so they exit
    for c in consumers:
        c.join()
    print(len(results), "items processed")


if __name__ == "__main__":
    main()
```

注意事項：每次 `get()` 都要在 `finally` 區塊中呼叫剛好一次 `task_done()`，否則 `join()` 會永遠等下去。3.12 或更舊的版本沒有 `shutdown()`；改為每個消費者放入一個哨兵值（例如 `None`）。`shutdown(immediate=True)` 會丟棄排隊中的項目，所以只在取消時使用。

## Free-threaded CPython

PEP 703 令 GIL 變成可選，Python 3.13 以實驗性質（第一階段）推出 free-threaded 版本。PEP 779 定下了獲得支援地位的準則，而 3.14 的發佈說明寫道：「The free-threaded build of Python is now supported and no longer experimental.」這就是第二階段：獲正式支援，但屬可選而非預設；第三階段會否把它設為預設仍未決定。Python 3.15 加入 `abi3t` 穩定 ABI（PEP 803），讓同一個擴充二進位檔可以支援多個 free-threaded 版本，而且其官方 macOS 安裝程式預設會安裝 free-threading 支援。

這個解釋器是獨立的執行檔：`python3.13t`、`python3.14t` 或 `python3.15t`。可以在 python.org 的 Windows 和 macOS 安裝程式中選擇 free-threaded 選項安裝（自 3.13 起），或使用支援 free-threaded CPython 3.13+ 的 [uv](/docs/programming-langauge/python/uv)：

```bash
uv python install 3.14t
uv run --python 3.14t python -c "import sys, sysconfig; print(sysconfig.get_config_var('Py_GIL_DISABLED'), sys._is_gil_enabled())"
```

在關閉了 GIL 的 free-threaded 版本上，這會印出 `1 False`。`Py_GIL_DISABLED` 說明版本支援甚麼；`sys._is_gil_enabled()`（3.13 加入）說明執行時的實際情況。在 3.14+，uv 可能會使用它在 `PATH` 上最先找到的 free-threaded 解釋器；要強制使用有 GIL 的版本，請指定 `+gil` 變體。

Free-threaded 版本仍然可以帶着 GIL 執行：你可以設定 `PYTHON_GIL=1` 或 `-X gil=1` 手動啟用；而只有在匯入一個沒有透過 `Py_mod_gil` 宣告支援 free-threading 的 C 擴充模組時，GIL 才會自動重新啟用（CPython 會印出警告）。`PYTHON_GIL=0` 或 `-X gil=0`（命令列選項優先於環境變數）可以強制關閉 GIL。只應在測試過後才這樣做，因為該擴充從未承諾這樣是安全的。

注意事項：

- **擴充模組。** Free-threaded wheel 有自己的標籤（例如 `cp314t`）。含 C 程式碼但沒有這類 wheel 的套件會退回從原始碼建置，而沒有宣告支援的擴充會重新啟用 GIL。請先查看官方指南所連結的追蹤頁面。
- **單執行緒開銷。** 3.14 發佈說明指出約為 5-10%。3.15 指南報告的平均值由 macOS aarch64 約 1% 到 x86-64 Linux 約 8%（pyperformance）。記憶體用量亦會較高。
- **執行緒安全仍然是你的責任。** 內建的 `dict`、`list` 和 `set` 使用內部鎖，但你自己的多步驟更新仍然需要 `Lock`。在執行緒之間共用同一個 iterator 或 generator 並不安全；3.15 為此加入了 `threading.serialize_iterator` 和 `threading.concurrent_tee`。
- **行為差異。** 新執行緒會以呼叫者 `contextvars` context 的副本啟動，而 `warnings.catch_warnings` 會使用 context variable。兩者在有 GIL 的版本上預設關閉。

## 改用進程或 asyncio

在預設版本上處理 CPU 密集的純 Python 工作，應使用進程。`ProcessPoolExecutor` 的 API 與執行緒池相同，但每個 worker 都是擁有自己 GIL 的獨立進程：

```python
import math
from concurrent.futures import ProcessPoolExecutor

NUMBERS = [112_272_535_095_293, 112_582_705_942_171, 115_280_095_190_773, 115_797_848_077_099]


def is_prime(n: int) -> bool:
    if n < 2:
        return False
    if n % 2 == 0:
        return n == 2
    for i in range(3, math.isqrt(n) + 1, 2):
        if n % i == 0:
            return False
    return True


def main() -> None:
    with ProcessPoolExecutor() as pool:
        for n, prime in zip(NUMBERS, pool.map(is_prime, NUMBERS)):
            print(f"{n} is prime: {prime}")


if __name__ == "__main__":
    main()
```

注意事項：要保留 `if __name__ == "__main__":` 防護，因為使用 `spawn` 和 `forkserver` 啟動方式時，子進程會重新匯入主模組。參數和結果都會被 pickle，所以 lambda 和已開啟的 socket 無法傳遞。3.14 把 POSIX 上的預設啟動方式由 `fork` 改為 `forkserver`（Windows 和 macOS 本來已使用 `spawn`），而自 3.12 起，`os.fork()` 偵測到多個執行緒時會發出 `DeprecationWarning`。

當你有數以千計的並行連線並使用非同步函式庫時，就用 asyncio：一個執行緒執行多個 task，並在每個 `await` 切換。無法避免的阻塞呼叫可用 `asyncio.to_thread()` 推到執行緒中執行，以免凍結 event loop：

```python
import asyncio
import time


def blocking_io(n: int) -> str:
    time.sleep(0.5)  # a sync library call
    return f"blocking {n}"


async def main() -> None:
    start = time.perf_counter()
    results = await asyncio.gather(
        *(asyncio.sleep(0.5, result=f"async {i}") for i in range(100)),
        *(asyncio.to_thread(blocking_io, i) for i in range(5)),
    )
    print(len(results), f"results in {time.perf_counter() - start:.2f}s")


if __name__ == "__main__":
    asyncio.run(main())
```

## 甚麼情況用甚麼工具

| 工作類型 | 最佳選擇 | 原因 |
| --- | --- | --- |
| 數十至數百個使用同步函式庫的阻塞式 I/O 呼叫 | `ThreadPoolExecutor` | 等待時會釋放 GIL；程式碼改動少 |
| 數以千計使用非同步函式庫的並行 socket | asyncio | 單一執行緒、task 成本低、少用鎖 |
| 預設版本上 CPU 密集的純 Python | `ProcessPoolExecutor` 或 `multiprocessing` | 每個進程一個 GIL，真正並行 |
| Free-threaded 版本上 CPU 密集的純 Python，且依賴套件相容 | 在 `python3.14t` 上用 `ThreadPoolExecutor` | 執行緒並行、共用記憶體、毋須 pickle |
| 會釋放 GIL 的繁重 C 程式碼（雜湊、壓縮、不少數值函式庫） | 執行緒 | 工作在 GIL 之外執行 |
| 單一進程內互相隔離的 CPU 工作（3.14+） | `InterpreterPoolExecutor` | 每個 worker 有自己的解釋器和自己的 GIL |
| 單一背景工作（心跳、輪詢器） | `threading.Thread` 加 `Event` | 簡單，生命週期清晰 |

## 常見陷阱

- 把 GIL 當成保護自己資料的鎖。它只保護 CPython 內部；複合更新仍然會出現競爭。
- 從不對 future 呼叫 `result()`，令 worker 的例外消失得無影無蹤。
- 因重複取得普通 `Lock`、取得鎖的次序不一致，或在同一個執行緒池內等待 future 而引致死鎖。
- 在 `async def` 程式碼中直接呼叫阻塞函數。
- 以為 free-threaded 版本一定較快。要實際量度，並用 `sys._is_gil_enabled()` 確認沒有擴充重新啟用了 GIL。

## 參考資料

- [threading: Thread-based parallelism](https://docs.python.org/3/library/threading.html)
- [concurrent.futures: Launching parallel tasks](https://docs.python.org/3/library/concurrent.futures.html)
- [queue: A synchronized queue class](https://docs.python.org/3/library/queue.html)
- [multiprocessing: Process-based parallelism](https://docs.python.org/3/library/multiprocessing.html)
- [asyncio: Coroutines and tasks](https://docs.python.org/3/library/asyncio-task.html)
- [Thread safety guarantees](https://docs.python.org/3/builtins/threadsafety.html)
- [Glossary: global interpreter lock](https://docs.python.org/3/glossary.html)
- [hashlib (GIL release for large inputs)](https://docs.python.org/3/library/hashlib.html)
- [Python support for free threading](https://docs.python.org/3/howto/free-threading-python.html)
- [C API extension support for free threading](https://docs.python.org/3/howto/free-threading-extensions.html)
- [Command line and environment (PYTHON_GIL)](https://docs.python.org/3/using/cmdline.html)
- [What's new in Python 3.13](https://docs.python.org/3/whatsnew/3.13.html)
- [What's new in Python 3.14](https://docs.python.org/3/whatsnew/3.14.html)
- [What's new in Python 3.15](https://docs.python.org/3/whatsnew/3.15.html)
- [PEP 703: Making the Global Interpreter Lock Optional in CPython](https://peps.python.org/pep-0703/)
- [PEP 779: Criteria for supported status for free-threaded Python](https://peps.python.org/pep-0779/)
- [PEP 803: Stable ABI for free-threaded builds](https://peps.python.org/pep-0803/)
- [uv: Python versions (free-threaded Python)](https://docs.astral.sh/uv/concepts/python-versions/)
