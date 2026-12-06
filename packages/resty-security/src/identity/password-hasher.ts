import {randomBytes, scrypt, timingSafeEqual} from "node:crypto";

/**
 * @since 9.1.0
 * @interface
 * @name PasswordHasher
 *
 * @description
 * Turns a password into a stored hash and checks a candidate against it.
 *
 * An interface rather than a fixed implementation so bcrypt or argon2 can be plugged in without
 * adding a dependency to this package.
 */
export interface PasswordHasher {
  /**
   * Derive a storable hash from a password
   * @param password the password as the user typed it
   * @returns the encoded hash, parameters included so it can be verified later
   */
  hash(password: string): Promise<string>;

  /**
   * Check a password against a stored hash
   * @param password the candidate
   * @param stored the value `hash()` produced
   * @returns whether they match
   */
  verify(password: string, stored: string): Promise<boolean>;
}

/**
 * @since 9.1.0
 * @interface
 * @name ScryptOptions
 *
 * @description
 * Cost parameters. They are part of the stored hash, so raising them does not invalidate
 * existing hashes.
 */
export interface ScryptOptions {
  /** CPU/memory cost, must be a power of two */
  cost?: number;
  /** block size */
  blockSize?: number;
  /** parallelisation */
  parallelisation?: number;
  /** derived key length in bytes */
  keyLength?: number;
  /** salt length in bytes */
  saltLength?: number;
}

const DEFAULTS = {
  cost: 16384,
  blockSize: 8,
  parallelisation: 1,
  keyLength: 64,
  saltLength: 16
};

function derive(password: string, salt: Buffer, options: Required<ScryptOptions>, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      length,
      {N: options.cost, r: options.blockSize, p: options.parallelisation, maxmem: 256 * options.cost * options.blockSize},
      /* istanbul ignore next: scrypt throws synchronously on bad parameters, so reject is a guard */
      (error, key) => error ? reject(error) : resolve(key)
    );
  });
}

/**
 * @since 9.1.0
 * @class
 * @name ScryptPasswordHasher
 * @constructor
 *
 * @description
 * Password hashing with `node:crypto` scrypt, no external dependency.
 *
 * The stored format is `scrypt$N$r$p$salt$hash`, all base64 except the numbers, so the cost
 * parameters travel with the hash and can be raised later. Comparison is `timingSafeEqual`, and
 * a malformed hash is a rejected verification rather than an exception.
 */
export class ScryptPasswordHasher implements PasswordHasher {
  private readonly options: Required<ScryptOptions>;

  /**
   * @param options scrypt parameters; omitted ones fall back to the defaults documented on
   * `ScryptOptions`, and an invalid `cost` throws here rather than at the first hash
   */
  constructor(options: ScryptOptions = {}) {
    this.options = {...DEFAULTS, ...options};
    /**
     * `cost` is scrypt's `N`: a positive power of two. The bit trick alone accepts 0, because
     * `0 & -1 === 0`, and scrypt then fails at hash time instead of at construction.
     */
    if (!Number.isInteger(this.options.cost) || this.options.cost < 2 ||
      (this.options.cost & (this.options.cost - 1)) !== 0) {
      throw new Error("ScryptPasswordHasher: cost must be a power of two greater than 1");
    }
  }

  /**
   * Derive a hash with a fresh random salt
   *
   * The parameters travel inside the result, so raising `cost` later does not invalidate existing
   * hashes: verification reads them from the stored value rather than from this instance.
   *
   * @param password the password
   * @returns `scrypt$cost$blockSize$parallelisation$salt$key`
   */
  async hash(password: string): Promise<string> {
    const salt = randomBytes(this.options.saltLength);
    const key = await derive(password, salt, this.options, this.options.keyLength);
    return [
      "scrypt",
      this.options.cost,
      this.options.blockSize,
      this.options.parallelisation,
      salt.toString("base64"),
      key.toString("base64")
    ].join("$");
  }

  /**
   * Check a password against a stored hash
   *
   * A malformed or foreign hash answers `false` rather than throwing, so a corrupted row rejects
   * the login instead of failing the request.
   *
   * @param password the candidate
   * @param stored the value `hash()` produced
   * @returns whether they match
   */
  async verify(password: string, stored: string): Promise<boolean> {
    const parts = String(stored ?? "").split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") {
      return false;
    }
    const [, cost, blockSize, parallelisation, saltValue, hashValue] = parts;
    const options: Required<ScryptOptions> = {
      cost: Number(cost),
      blockSize: Number(blockSize),
      parallelisation: Number(parallelisation),
      keyLength: this.options.keyLength,
      saltLength: this.options.saltLength
    };
    if (!Number.isInteger(options.cost) || options.cost <= 0) {
      return false;
    }
    /**
     * `Buffer.from(x, "base64")` never throws: invalid characters are skipped, an unusable string
     * yields an empty buffer. The length check below is what rejects a malformed hash.
     */
    const expected = Buffer.from(hashValue, "base64");
    if (expected.length === 0) {
      return false;
    }
    /** derived with the stored key length, so the two buffers always match in size */
    const actual = await derive(password, Buffer.from(saltValue, "base64"), options, expected.length);
    return timingSafeEqual(actual, expected);
  }
}
