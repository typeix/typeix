# Performance and memory report

Scripts live in `packages/testing/scripts` and run against the built workspace packages:

```bash
npm run benchmark --workspace @typeix/testing
npm run stress:memory --workspace @typeix/testing
```

`scripts/benchmark.js` records operations/sec, p50/p95/p99 latency, heap delta, current heap/RSS and
a GC observer count (when the runtime reports GC entries). It uses a real `http.Server` through
`pipeServer` (and `pipeGraphQL` for the GraphQL benchmark) on an ephemeral loopback port with a
keep-alive agent — no fake server. `scripts/memory-stress.js` must run with `node --expose-gc` (the
package script does that) and fails on heap growth above 100 MB or leaked child injectors.

## Sample run — 2026-12-15, Node v26.13.1 (this machine)

| Benchmark | ops/sec | p50 ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: | ---: |
| injector create/destroy | 4,899,960 | 0.00013 | 0.00017 | 0.00042 |
| provider registration | 8,119,355 | 0.00008 | 0.00012 | 0.00013 |
| value provider resolution | 6,591,162 | 0.00012 | 0.00017 | 0.00017 |
| nested provider resolution | 828,136 | 0.00117 | 0.00146 | 0.00171 |
| async provider resolution | 2,731,152 | 0.00029 | 0.00046 | 0.00054 |
| singleton resolution | 14,040,097 | 0.00004 | 0.00008 | 0.00008 |
| request-scoped provider resolution | 749,673 | 0.00125 | 0.00167 | 0.00229 |
| metadata scan cold | 929,152 | 0.00092 | 0.00192 | 0.00317 |
| metadata cache hit | 18,540,547 | 0.00004 | 0.00004 | 0.00008 |
| controller creation | 873,223 | 0.00096 | 0.00129 | 0.00138 |
| full request execution (real HTTP server) | 18,518 | 0.04696 | 0.09254 | 0.12979 |
| GraphQL resolver execution (real HTTP server) | 8,298 | 0.11321 | 0.16729 | 0.23096 |

Heap after the benchmark: 28.70 MB heapUsed, RSS 143.61 MB, external 4.35 MB; the GC observer
reported 0 events during the measured window (no forced collection was enabled in this run).

## Memory stress run

Phase 1 — 5 batches x 20,000 create/destroy injector cycles:
- baseline heap 7.82 MB, RSS 74.02 MB
- after GC: heap 6.66 MB (growth -1.16 MB), RSS 82.81 MB (growth +8.79 MB)
- live children after each destroy loop: 0

Phase 2 — 100,000 sequential real HTTP requests (`pipeServer` + real `http.Server`):
- baseline heap 7.00 MB, RSS 83.69 MB
- final: heap 9.86 MB (growth +2.86 MB), RSS 114.78 MB (growth +31.09 MB)
- elapsed 4,182 ms (~23,900 requests/sec)
- result: PASS

## Caveats

- Microbenchmarks use a single process and a quiet local machine; absolute numbers are not a
  cross-machine contract. The deterministic assertions (isolation, no child accumulation, no
  unbounded heap growth) are what the suite pins.
- The full request benchmark boots a real `http.Server` through `pipeServer` on an ephemeral
  loopback port and sends real HTTP requests over a keep-alive agent, so it includes socket and
  parser overhead; it is the real user simulation path used by the isolation, stress and
  lifecycle suites.
- Memory tests run in their own process (`stress:memory`) so GC timing does not contaminate the
  functional suite; correctness tests never depend on GC timing.

Full findings and prioritised fixes: [`findings.md`](./findings.md).
