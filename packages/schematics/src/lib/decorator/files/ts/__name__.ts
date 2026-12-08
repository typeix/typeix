import {createMethodDecorator} from "@typeix/metadata";

/**
 * <%= classify(name) %>
 *
 * A method decorator built on `createMethodDecorator`, the same factory the framework's own
 * decorators use. The decorated call is forwarded unchanged; replace the body with the behaviour you
 * need and read the recorded metadata with `getMetadata`.
 */
export function <%= classify(name) %>(): MethodDecorator {
  return createMethodDecorator(<%= classify(name) %>, {});
}
