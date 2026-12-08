export interface AngularAppOptions {
  /**
   * The name of the Angular client application.
   */
  name: string;
  /**
   * Directory the client is written to, defaults to `apps/<name>`.
   */
  root?: string;
  /**
   * Stylesheet format the client uses.
   */
  style?: string;
  /**
   * Generate a routing module in the client.
   */
  routing?: boolean;
}
