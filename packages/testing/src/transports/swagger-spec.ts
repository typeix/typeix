import {ApiOperation, ApiProperty, ApiResponse, SwaggerConfiguration, pipeSwagger} from "@typeix/resty-swagger";
import {Controller, GET, Query, RootModule, PathParam} from "@typeix/resty";
import {bootServer, send} from "../helpers/http";
import {barrier, Barrier} from "../helpers/synchronization";

class OrderDto {
  @ApiProperty()
  id: string;
}

@Controller({path: "/swagger-orders"})
class SwaggerOrdersController {
  @GET()
  @ApiOperation({summary: "List orders"})
  @ApiResponse({status: 200, type: OrderDto, isArray: true})
  list(): OrderDto[] {
    return [{id: "one"}];
  }

  @GET("<id>")
  @ApiOperation({summary: "Read an order"})
  @ApiResponse({status: 200, type: OrderDto})
  read(@PathParam("id") id: string, @Query() query: any): OrderDto {
    return {id: `${id}:${query.tag ?? ""}`};
  }
}

@SwaggerConfiguration({
  path: "/docs",
  info: {title: "Isolation API", version: "1.2.3"},
  yaml: true
})
@RootModule({shared_providers: [], controllers: [SwaggerOrdersController]})
class SwaggerApplication {
}

describe("swagger transport", () => {

  it("should serve the document, yaml and ui on a real server", async () => {
    const booted = await bootServer(SwaggerApplication);
    await pipeSwagger(booted.server, SwaggerApplication);
    try {
      const document = await send(booted.port, {path: "/docs/openapi.json"});
      expect(document.status).toBe(200);
      expect(document.headers["content-type"]).toContain("application/json");
      expect(document.json.info.title).toBe("Isolation API");
      expect(document.json.info.version).toBe("1.2.3");
      expect(Object.keys(document.json.paths).sort()).toEqual(["/swagger-orders", "/swagger-orders/{id}"]);
      expect(document.json.components.schemas.OrderDto).toBeDefined();

      const yaml = await send(booted.port, {path: "/docs/openapi.yaml"});
      expect(yaml.status).toBe(200);
      expect(yaml.body).toContain("openapi:");
      expect(yaml.body).toContain("OrderDto");

      const page = await send(booted.port, {path: "/docs"});
      expect(page.status).toBe(200);
      expect(page.headers["content-type"]).toContain("text/html");
    } finally {
      await booted.close();
    }
  });

  it("should keep application routes working when swagger is piped", async () => {
    const booted = await bootServer(SwaggerApplication);
    await pipeSwagger(booted.server, SwaggerApplication);
    try {
      const first = await send(booted.port, {path: "/swagger-orders"});
      expect(first.status).toBe(200);
      expect(first.json).toEqual([{id: "one"}]);

      const second = await send(booted.port, {path: "/swagger-orders/42?tag=x"});
      expect(second.status).toBe(200);
      expect(second.json).toEqual({id: "42:x"});
    } finally {
      await booted.close();
    }
  });

  it("should serve the openapi document consistently to 20 concurrent clients", async () => {
    const booted = await bootServer(SwaggerApplication);
    await pipeSwagger(booted.server, SwaggerApplication);
    const count = 20;
    const gate: Barrier = barrier(count);
    try {
      const responses = await Promise.all(Array.from({length: count}, async () => {
        await gate.wait();
        return await send(booted.port, {path: "/docs/openapi.json"});
      }));
      const titles = new Set<string>();
      for (const response of responses) {
        expect(response.status).toBe(200);
        titles.add(response.json.info.title);
        expect(Object.keys(response.json.paths).length).toBe(2);
      }
      expect(titles.size).toBe(1);
    } finally {
      await booted.close();
    }
  });

  it("should refuse to pipe before pipeServer", async () => {
    @RootModule({shared_providers: [], controllers: []})
    class NeverPipedApplication {
    }
    const {createServer} = require("http");
    await expect(pipeSwagger(createServer(), NeverPipedApplication)).rejects.toThrow(
      "Rest application server must be initialized, please use await pipeServer(server, Application) first"
    );
  });
});
