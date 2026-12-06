import {appendVary} from "./headers";

function responseWith(existing?: any) {
  const headers: Record<string, any> = {};
  if (existing !== undefined) {
    headers.vary = existing;
  }
  return {
    headers,
    getHeader: (name: string) => headers[name.toLowerCase()],
    setHeader: (name: string, value: any) => {
      headers[name.toLowerCase()] = value;
    }
  };
}

describe("appendVary", () => {

  it("should set the header when it is absent", () => {
    const response = responseWith();
    appendVary(response, "Origin");
    expect(response.headers.vary).toBe("Origin");
  });

  it("should append to a single existing value", () => {
    /** the shape `getHeader` answers for one value written before */
    const response = responseWith("Accept-Encoding");
    appendVary(response, "Origin");
    expect(response.headers.vary).toBe("Accept-Encoding, Origin");
  });

  it("should append to an existing list", () => {
    /** `getHeader` answers an array when several values were written */
    const response = responseWith(["Accept-Encoding", "Accept-Language"]);
    appendVary(response, "Origin");
    expect(response.headers.vary).toBe("Accept-Encoding, Accept-Language, Origin");
  });

  it("should not repeat an entry, whatever its casing", () => {
    const response = responseWith("origin");
    appendVary(response, "Origin");
    expect(response.headers.vary).toBe("origin");
  });

  it("should skip an empty value", () => {
    const response = responseWith("Accept-Encoding");
    appendVary(response, "  ,  ");
    expect(response.headers.vary).toBe("Accept-Encoding");
  });

  it("should accept several values at once", () => {
    const response = responseWith();
    appendVary(response, "Origin, Accept-Encoding");
    expect(response.headers.vary).toBe("Origin, Accept-Encoding");
  });
});
