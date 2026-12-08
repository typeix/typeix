export interface SubAppOptions {
  /**
   * The name of the application.
   */
  name: string;
  /**
   * The path used to place the application.
   */
  path?: string;
  /**
   * Directory the application is written to, defaults to `apps/<name>`.
   */
  root?: string;
  /**
   * Application language.
   */
  language?: string;
  /**
   * Application author.
   */
  author?: string;
  /**
   * Application description.
   */
  description?: string;
  /**
   * Typeix version written into the project.
   */
  version?: string;
  /**
   * Package manager the generated scripts use.
   */
  packageManager?: string;
}
