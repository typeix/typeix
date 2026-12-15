export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: any) => void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

export interface Barrier {
  /** Wait until every party has arrived, then continue together. */
  wait(): Promise<void>;
}

export function barrier(parties: number): Barrier {
  let arrived = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  return {
    wait(): Promise<void> {
      arrived += 1;
      if (arrived >= parties) {
        release();
      }
      return gate;
    }
  };
}
