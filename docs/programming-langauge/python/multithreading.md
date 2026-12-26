---
sidebar_position: 9
description: Multithreading in Python with threading, ThreadPoolExecutor, locks and queues, what the GIL does and does not block, and how free-threaded CPython 3.14+ changes the picture.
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

# Multithreading in Python

Threads in Python share one process and one memory space. In the default CPython build the global interpreter lock (GIL) lets only one thread run Python bytecode at a time, so threads speed up waiting (network, disk, subprocesses) but not pure Python number crunching. Python 3.13 added a separate free-threaded build without the GIL, and in 3.14 that build became officially supported, though it is still not the default. This page covers the standard library tools, the synchronization primitives you actually need, and how to choose between threads, processes and asyncio. Facts were checked against the official Python 3.15.3 docs in December 2026.

## The GIL: what it blocks and what it does not

The GIL is a lock inside CPython that keeps the object model (reference counts, `dict`, `list`) safe without fine-grained locks. Threads take turns holding it.

- **Blocked:** CPU-bound pure Python. Four threads running a Python loop take about as long as one thread doing all the work.
- **Not blocked:** blocking I/O. The GIL is always released while a thread waits on a socket, a file, `time.sleep()` or a subprocess.
- **Not blocked:** C code that releases the GIL. `hashlib` releases it while hashing more than 2047 bytes at once, and compression modules and many third-party C extensions do the same for heavy work.

Run this on a normal build and then on a free-threaded build:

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

With the GIL, expect the two CPU lines to take about the same time, while the 4 sleeping threads finish in about 1 second instead of 4. On a free-threaded build with at least 4 idle cores, the 4 CPU-bound threads also run in parallel.

Gotchas: the GIL does not make your code thread-safe. `counter += 1` is a read, an add and a write, and another thread can run in between, so use a lock. `sys._is_gil_enabled()` does not exist before 3.13, hence the `getattr` fallback; the underscore marks it as CPython-specific.

## Threads: Thread, daemon and join

Use a raw `threading.Thread` for a few long-lived jobs: a poller, a heartbeat, a queue worker. For "run this function over many inputs", use a pool (next section).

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

Gotchas:

- Call `start()`, not `run()`, which executes in the current thread. `args` takes a tuple (or a list); a one-item tuple needs a trailing comma, as in `args=(stop,)`. `join(timeout=...)` always returns `None`, so check `is_alive()` to know whether it timed out.
- An exception inside a thread does not reach the caller. It goes to `threading.excepthook`, which prints a traceback, and the thread dies.
- Daemon threads are stopped abruptly at shutdown, so files and transactions may not be cleaned up. For a graceful stop, use a non-daemon thread and an `Event`. In the heartbeat example, `daemon=True` is only a safety net in case `main()` exits early; the `Event` is the real shutdown. There is no API to kill a thread.

## ThreadPoolExecutor: map, submit and as_completed

`concurrent.futures.ThreadPoolExecutor` reuses a fixed set of worker threads and returns `Future` objects that hold a result or an exception. It is the right default for I/O-bound fan-out with synchronous libraries such as Requests or a sync database driver. Use `map` for ordered results when one failure may stop the batch. Use `submit` plus `as_completed` to process results in completion order and handle each failure separately.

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

Gotchas:

- `map` collects the whole input up front. For huge inputs pass `buffersize=` (added in 3.14) or submit in batches.
- The default `max_workers` is `min(32, (os.process_cpu_count() or 1) + 4)` since 3.13 (3.8 to 3.12 used `os.cpu_count()`). For I/O work, set it to what the remote side can handle.
- Leaving the `with` block waits for every queued task. `pool.shutdown(cancel_futures=True)` drops tasks that have not started.
- A task that waits on another future from the same pool can deadlock once every worker is waiting. `future.result()` re-raises the worker's exception; an unchecked future hides it.

## Synchronization primitives

`Lock`, `RLock`, `Condition` and `Semaphore` all support `with`, which releases them even when an exception is raised; prefer it over manual `acquire()` and `release()`. `Event` (a one-off flag such as "stop now") is shown in the heartbeat example above.

### Lock and RLock

A `Lock` protects a shared value or a multi-step update. It can be held once; acquiring it again from the same thread deadlocks. An `RLock` counts acquisitions per owning thread, so a locked method can call another locked method.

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

Gotchas: keep critical sections short and never make network calls while holding a lock. When code needs two locks, always take them in the same order, or two threads can each hold one and wait forever.

### Condition

A `Condition` is for "wait until the shared state looks like X". `wait_for()` re-checks the predicate after every wake-up, which handles spurious wake-ups and races between waiters.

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

Gotchas: call `wait()` and `notify()` only while holding the condition. A notification sent before anyone waits is lost, which is why the predicate check matters.

### Semaphore

A semaphore caps concurrency for one part of a task, for example at most 3 database connections across 10 worker threads. `BoundedSemaphore` raises `ValueError` when released more often than acquired, which catches bugs early. If the whole task needs the resource, a pool with `max_workers=3` is simpler than a semaphore.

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

### queue.Queue producer and consumer

Passing items through a `queue.Queue` is safer than sharing mutable objects. A bounded queue (`maxsize`) gives backpressure because `put()` blocks when it is full. `Queue.shutdown()` and `queue.ShutDown` were added in 3.13.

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

Gotchas: call `task_done()` exactly once per `get()`, in a `finally` block, or `join()` waits forever. On 3.12 and older there is no `shutdown()`; put one sentinel (for example `None`) per consumer instead. `shutdown(immediate=True)` discards queued items, so keep it for cancellation.

## Free-threaded CPython

PEP 703 made the GIL optional, and Python 3.13 shipped the free-threaded build as experimental (phase I). PEP 779 defined the criteria for supported status, and the 3.14 release notes say "The free-threaded build of Python is now supported and no longer experimental." That is phase II: supported, but optional and not the default; whether phase III makes it the default is still undecided. Python 3.15 adds the `abi3t` stable ABI (PEP 803) so one extension binary can target several free-threaded releases, and its official macOS installer installs free-threading support by default.

The interpreter is a separate executable: `python3.13t`, `python3.14t` or `python3.15t`. Install it with the free-threaded option in the python.org Windows and macOS installers (since 3.13), or with [uv](/docs/programming-langauge/python/uv), which supports free-threaded CPython 3.13+:

```bash
uv python install 3.14t
uv run --python 3.14t python -c "import sys, sysconfig; print(sysconfig.get_config_var('Py_GIL_DISABLED'), sys._is_gil_enabled())"
```

On a free-threaded build with the GIL off this prints `1 False`. `Py_GIL_DISABLED` tells you what the build supports; `sys._is_gil_enabled()` (added in 3.13) tells you what is happening at runtime. For 3.14+, uv may use a free-threaded interpreter it finds first on `PATH`; request the `+gil` variant to force the GIL build.

A free-threaded build can still run with the GIL: when you set `PYTHON_GIL=1` or `-X gil=1`, and automatically when you import a C extension that does not declare `Py_mod_gil` support (CPython prints a warning). `PYTHON_GIL=0` or `-X gil=0` (the option wins over the variable) forces it off anyway. Only do that after testing, because the extension never promised it is safe.

Gotchas:

- **Extensions.** Free-threaded wheels have their own tags (for example `cp314t`). A package with C code but no such wheel falls back to a source build, and an extension that does not declare support re-enables the GIL. Check the trackers linked from the official how-to first.
- **Single-threaded overhead.** The 3.14 release notes put it at roughly 5-10%. The 3.15 how-to reports an average of about 1% on macOS aarch64 to 8% on x86-64 Linux (pyperformance). Memory use is also higher.
- **Thread safety is still your job.** Built-in `dict`, `list` and `set` use internal locks, but your multi-step updates still need a `Lock`. Sharing one iterator or generator between threads is not safe; 3.15 adds `threading.serialize_iterator` and `threading.concurrent_tee` for that.
- **Behaviour differences.** New threads start with a copy of the caller's `contextvars` context, and `warnings.catch_warnings` uses a context variable. Both default to off on the GIL build.

## Processes and asyncio instead

Use processes for CPU-bound pure Python on the default build. `ProcessPoolExecutor` has the same API as the thread pool, but each worker is a separate process with its own GIL:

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

Gotchas: keep the `if __name__ == "__main__":` guard, because with the `spawn` and `forkserver` start methods children re-import the main module. Arguments and results are pickled, so lambdas and open sockets do not travel. In 3.14 the default start method on POSIX changed from `fork` to `forkserver` (Windows and macOS already used `spawn`), and since 3.12 `os.fork()` raises a `DeprecationWarning` when it detects multiple threads.

Use asyncio when you have thousands of concurrent connections and async libraries: one thread runs many tasks and switches at each `await`. Push unavoidable blocking calls to a thread with `asyncio.to_thread()` so they do not freeze the event loop:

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

## Which tool when

| Workload | Best fit | Why |
| --- | --- | --- |
| Tens to hundreds of blocking I/O calls with sync libraries | `ThreadPoolExecutor` | GIL is released while waiting; small code change |
| Thousands of concurrent sockets with async libraries | asyncio | One thread, cheap tasks, few locks |
| CPU-bound pure Python on the default build | `ProcessPoolExecutor` or `multiprocessing` | One GIL per process, true parallelism |
| CPU-bound pure Python on a free-threaded build with compatible dependencies | `ThreadPoolExecutor` on `python3.14t` | Parallel threads, shared memory, no pickling |
| Heavy C code that releases the GIL (hashing, compression, many numeric libraries) | Threads | The work runs outside the GIL |
| Isolated CPU work inside one process (3.14+) | `InterpreterPoolExecutor` | Each worker has its own interpreter and its own GIL |
| One background job (heartbeat, poller) | `threading.Thread` plus `Event` | Simple, explicit lifetime |

## Common pitfalls

- Treating the GIL as a lock for your data. It protects CPython internals only; compound updates still race.
- Never calling `result()` on futures, so worker exceptions disappear.
- Deadlocks from re-acquiring a plain `Lock`, inconsistent lock order, or waiting on a future inside the same pool.
- Calling blocking functions directly inside `async def` code.
- Assuming the free-threaded build is faster. Measure, and confirm with `sys._is_gil_enabled()` that no extension re-enabled the GIL.

## References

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
