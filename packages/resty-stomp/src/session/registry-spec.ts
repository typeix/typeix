import {DestinationRegistry, compileDestination, matchDestination} from "./registry";

describe("destination patterns", () => {

  it("should match a literal destination exactly", () => {
    const compiled = compileDestination("/app/chat.send");
    expect(compiled.literal).toBe("/app/chat.send");
    expect(matchDestination(compiled, "/app/chat.send")).not.toBeNull();
    expect(matchDestination(compiled, "/app/chat.send.extra")).toBeNull();
    expect(matchDestination(compiled, "/app/chat")).toBeNull();
  });

  it("should treat a dot as a literal", () => {
    const compiled = compileDestination("/app/a.b");
    expect(compiled.regex.test("/app/a.b")).toBe(true);
    expect(compiled.regex.test("/app/axb")).toBe(false);
  });

  it("should match one segment with *", () => {
    const compiled = compileDestination("/topic/*");
    expect(matchDestination(compiled, "/topic/chat")).not.toBeNull();
    expect(matchDestination(compiled, "/topic/a/b")).toBeNull();
    expect(compiled.literal).toBeUndefined();
  });

  it("should match the remainder with **", () => {
    const compiled = compileDestination("/topic/**");
    expect(matchDestination(compiled, "/topic")).not.toBeNull();
    expect(matchDestination(compiled, "/topic/a")).not.toBeNull();
    expect(matchDestination(compiled, "/topic/a/b/c")).not.toBeNull();
    expect(matchDestination(compiled, "/other/a")).toBeNull();
  });

  it("should capture a named segment", () => {
    const compiled = compileDestination("/app/rooms/<room>/messages");
    const match = matchDestination(compiled, "/app/rooms/red/messages");
    expect(match).toEqual({params: {room: "red"}});
    expect(matchDestination(compiled, "/app/rooms/red/other")).toBeNull();
  });

  it("should capture several names", () => {
    const compiled = compileDestination("/t/<tenant>/r/<room>");
    expect(compiled.params).toEqual(["tenant", "room"]);
    expect(matchDestination(compiled, "/t/acme/r/red")).toEqual({params: {tenant: "acme", room: "red"}});
  });

  it("should combine captures and wildcards", () => {
    const compiled = compileDestination("/app/<room>/*");
    expect(matchDestination(compiled, "/app/red/anything")).toEqual({params: {room: "red"}});
    expect(matchDestination(compiled, "/app/red/a/b")).toBeNull();
  });

  it("should reject an empty pattern", () => {
    expect(() => compileDestination("")).toThrow(/non-empty/);
  });

  it("should reject an unclosed capture", () => {
    expect(() => compileDestination("/a/<room")).toThrow(/unclosed capture/);
  });

  it("should reject an empty capture name", () => {
    expect(() => compileDestination("/a/<>")).toThrow(/empty capture name/);
  });

  it("should weight a literal above a wildcard", () => {
    const literal = compileDestination("/topic/chat");
    const tail = compileDestination("/topic/**");
    expect(literal.weight).toBeGreaterThan(tail.weight);
  });
});

describe("DestinationRegistry", () => {

  it("should resolve an exact destination through the map", () => {
    const registry = new DestinationRegistry();
    const handler = {name: "chat"};
    registry.add("/app/chat.send", handler);
    expect(registry.resolve("/app/chat.send")).toEqual({handler, params: {}});
  });

  it("should prefer an exact destination over a broader pattern", () => {
    const registry = new DestinationRegistry();
    const broad = {name: "broad"};
    const exact = {name: "exact"};
    registry.add("/app/**", broad);
    registry.add("/app/chat.send", exact);
    /**
     * A literal destination always wins, whatever the declaration order: otherwise a catch-all
     * declared above it would make the specific handler unreachable.
     */
    expect(registry.resolve("/app/chat.send")!.handler).toBe(exact);
  });

  it("should fall back to patterns in declaration order", () => {
    const registry = new DestinationRegistry();
    const first = {name: "first"};
    const second = {name: "second"};
    registry.add("/app/**", first);
    registry.add("/app/**", second);
    expect(registry.resolve("/app/other")!.handler).toBe(first);
  });

  it("should capture parameters through the registry", () => {
    const registry = new DestinationRegistry();
    registry.add("/app/rooms/<room>", {name: "room"});
    expect(registry.resolve("/app/rooms/red")!.params).toEqual({room: "red"});
  });

  it("should return null for an unknown destination", () => {
    const registry = new DestinationRegistry();
    registry.add("/app/chat.send", {name: "chat"});
    expect(registry.resolve("/app/nowhere")).toBeNull();
  });

  it("should expose the registered patterns", () => {
    const registry = new DestinationRegistry();
    registry.add("/a", {});
    registry.add("/b", {});
    expect(registry.patterns.map(item => item.pattern)).toEqual(["/a", "/b"]);
  });
});
