# Router matching benchmark

Measured 2026-12-15, Node v26.13.1, median microseconds per `Router.parseRequest` call
(`Iterations: 1000`, 5 samples, warmup included).

Reproduce:

```bash
npm run bench:routing --workspace @typeix/router
```

Raw data:

- `route-matching-baseline.json` — before the route index and single-match parser change
- `route-matching-after.json` — after the change
- `route-matching-latest.json` — written by the npm script above

## Before → after

| Routes | Scenario | Baseline | After | Speedup |
| ---: | --- | ---: | ---: | ---: |
| 51 | static route hit (matched last) | 3.37 µs | 0.609 µs | 5.5x |
| 51 | parameterized route hit (matched last) | 3.255 µs | 0.744 µs | 4.4x |
| 51 | 404 unmatched path | 4.194 µs | 1.452 µs | 2.9x |
| 51 | 404 shared prefix path (`/api/nope/x`) | 4.000 µs | 1.468 µs | 2.7x |
| 51 | method miss on matching path | 1.212 µs | 1.254 µs | 1.0x |
| 201 | static route hit (matched last) | 14.276 µs | 0.598 µs | 23.9x |
| 201 | parameterized route hit (matched last) | 14.587 µs | 0.721 µs | 20.2x |
| 201 | 404 unmatched path | 17.512 µs | 1.326 µs | 13.2x |
| 201 | 404 shared prefix path (`/api/nope/x`) | 17.196 µs | 1.416 µs | 12.1x |
| 201 | method miss on matching path | 1.195 µs | 1.164 µs | 1.0x |
| 401 | static route hit (matched last) | 29.920 µs | 0.699 µs | 42.8x |
| 401 | parameterized route hit (matched last) | 31.084 µs | 0.587 µs | 53.0x |
| 401 | 404 unmatched path | 33.725 µs | 1.214 µs | 27.8x |
| 401 | 404 shared prefix path (`/api/nope/x`) | 32.010 µs | 1.341 µs | 23.9x |
| 401 | method miss on matching path | 1.022 µs | 1.209 µs | 0.8x |

The method-miss row is already a cheap early rejection; the 0.8-1.0x values are measurement noise
around the `parseURI` + async wrapper floor.
