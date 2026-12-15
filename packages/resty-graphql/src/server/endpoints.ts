import type {
  IRouteHandler,
  IResolvedRoute
} from "@typeix/resty";
import {
  Controller,
  GET,
  POST,
  getResponse,
  Inject,
  Injector,
  ResolvedRoute
} from "@typeix/resty";

/**
 * Provider token holding the graphql handler of a mount
 * @since 9.0.0
 */
export const GRAPHQL_HANDLER = "GRAPHQL_HANDLER";

/**
 * Provider token holding the rendered SDL of a mount, always provided so the endpoint can be
 * instantiated even when the SDL route is not registered.
 * @since 9.0.0
 */
export const GRAPHQL_SDL = "GRAPHQL_SDL";

/**
 * GraphQL endpoints as real controller methods.
 *
 * This class is never listed in a module `controllers` array, so `pipeServer` does not
 * register it. `pipeGraphQL` registers the methods it needs through `createRouteHandler`,
 * which puts the endpoint into the normal resty pipeline: interceptors (authentication,
 * authorization) and `@OnError` now run for `/graphql` too.
 *
 * @since 9.0.0
 */
@Controller({path: ""})
export class GraphQLEndpoints {

  @Inject() private injector: Injector;
  @Inject(GRAPHQL_HANDLER) private handler: IRouteHandler;
  @Inject(GRAPHQL_SDL) private sdl: string;
  @ResolvedRoute() private route: IResolvedRoute;

  @POST()
  async execute(): Promise<any> {
    return await this.handler(this.injector, this.route);
  }

  @GET()
  async read(): Promise<any> {
    return await this.handler(this.injector, this.route);
  }

  @GET()
  schema(): string {
    getResponse(this.injector).setHeader("Content-Type", "text/plain; charset=utf-8");
    return this.sdl;
  }
}
