import {Writable} from "stream";
import {Injector, verifyProvider, verifyProviders} from "@typeix/di";
import {Logger, verifyLoggerInProviders} from "@typeix/logger";

describe("@typeix/logger", () => {

  it("should write through the configured pino destination and honour the level", async () => {
    const lines: Array<string> = [];
    const stream = new Writable({
      write(chunk, encoding, callback): void {
        lines.push(chunk.toString());
        callback();
      }
    });
    const logger = new Logger({options: {level: "info"}, stream: stream as any});
    expect(logger.isLevelEnabled("debug")).toBe(false);
    expect(logger.isLevelEnabled("info")).toBe(true);

    logger.debug("hidden-debug");
    logger.info("visible-info");
    logger.warn({"k": "v"}, "visible-warn");
    await new Promise(resolve => setTimeout(resolve, 20));

    const joined = lines.join("");
    expect(joined).not.toContain("hidden-debug");
    expect(joined).toContain("visible-info");
    expect(joined).toContain("visible-warn");
  });

  it("should return the logger instance from each level method", () => {
    const stream = new Writable({
      write(chunk, encoding, callback): void {
        callback();
      }
    });
    const logger = new Logger({options: {level: "silent"}, stream: stream as any});
    expect(logger.fatal("a")).toBe(logger);
    expect(logger.error("a")).toBe(logger);
    expect(logger.warn("a")).toBe(logger);
    expect(logger.info("a")).toBe(logger);
    expect(logger.debug("a")).toBe(logger);
    expect(logger.trace("a")).toBe(logger);
    expect(logger.silent("a")).toBe(logger);
  });

  it("should be usable through the injector when registered", async () => {
    const stream = new Writable({
      write(chunk, encoding, callback): void {
        callback();
      }
    });
    const providers = [verifyProvider(Logger)];
    const injector = new Injector();
    await injector.createAndResolve(
      {provide: Logger, useFactory: () => new Logger({options: {level: "silent"}, stream: stream as any})},
      []
    );
    expect(injector.get(Logger)).toBeInstanceOf(Logger);
  });

  it("should append a default logger provider when none is present", () => {
    const providers: Array<any> = [verifyProvider({provide: "other", useValue: 1})];
    verifyLoggerInProviders(providers);
    expect(verifyProviders(providers).some(item => item.provide === Logger)).toBe(true);
    const count = providers.length;
    verifyLoggerInProviders(providers);
    expect(providers.length).toBe(count);
  });

  it("should describe the development config", () => {
    const config = Logger.developmentConfig();
    expect(config.level).toBe("debug");
    expect(config.transport).toBeDefined();
  });
});
