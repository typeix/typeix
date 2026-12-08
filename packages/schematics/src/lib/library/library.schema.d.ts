export interface LibraryOptions {
  /**
   * The name of the library.
   */
  name: string;
  /**
   * The path used to place the library.
   */
  path?: string;
  /**
   * Directory the library is written to, defaults to `libs/<name>`.
   */
  root?: string;
  /**
   * The package name written into the library `package.json`.
   */
  packageName?: string;
  /**
   * Application language.
   */
  language?: string;
  /**
   * Specifies if a spec file is generated.
   */
  spec?: boolean;
}
