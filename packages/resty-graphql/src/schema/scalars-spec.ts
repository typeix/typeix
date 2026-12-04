import {Kind} from "graphql";
import {Base64, DateTime, JSONScalar} from "./scalars";

function literal(kind: string, value?: any): any {
  return {kind, value: value === undefined ? "" : String(value)};
}

describe("scalars", () => {

  describe("DateTime", () => {
    const date = new Date("2024-01-02T03:04:05.000Z");

    it("should serialize a date and pass anything else through", () => {
      expect(DateTime.serialize(date)).toBe("2024-01-02T03:04:05.000Z");
      expect(DateTime.serialize("iso")).toBe("iso");
    });

    it("should parse a value", () => {
      expect(DateTime.parseValue(date)).toBe(date);
      expect(DateTime.parseValue("2024-01-02T03:04:05.000Z")).toEqual(date);
    });

    it("should parse a string literal only", () => {
      expect(DateTime.parseLiteral(literal(Kind.STRING, "2024-01-02T03:04:05.000Z"))).toEqual(date);
      expect(DateTime.parseLiteral(literal(Kind.INT, "1"))).toBeNull();
    });
  });

  describe("Base64", () => {
    it("should serialize buffers to base64 and pass strings through", () => {
      expect(Base64.serialize(Buffer.from("hi"))).toBe("aGk=");
      expect(Base64.serialize("aGk=")).toBe("aGk=");
    });

    it("should parse a value into a buffer", () => {
      const buffer = Buffer.from("hi");
      expect(Base64.parseValue(buffer)).toBe(buffer);
      expect(Base64.parseValue("aGk=").toString()).toBe("hi");
    });

    it("should parse a string literal only", () => {
      expect(Base64.parseLiteral(literal(Kind.STRING, "aGk=")).toString()).toBe("hi");
      expect(Base64.parseLiteral(literal(Kind.INT, "1"))).toBeNull();
    });
  });

  describe("JSONScalar", () => {
    it("should pass values through", () => {
      expect(JSONScalar.serialize({a: 1})).toEqual({a: 1});
      expect(JSONScalar.parseValue([1, 2])).toEqual([1, 2]);
    });

    it("should convert literals", () => {
      expect(JSONScalar.parseLiteral(literal(Kind.NULL))).toBeNull();
      expect(JSONScalar.parseLiteral(literal(Kind.INT, "7"))).toBe(7);
      expect(JSONScalar.parseLiteral(literal(Kind.FLOAT, "1.5"))).toBe(1.5);
      expect(JSONScalar.parseLiteral(literal(Kind.BOOLEAN, "true"))).toBe("true");
      expect(JSONScalar.parseLiteral(literal(Kind.STRING, "x"))).toBe("x");
      expect(JSONScalar.parseLiteral({
        kind: Kind.LIST,
        values: [literal(Kind.INT, "1"), literal(Kind.STRING, "a")]
      } as any)).toEqual([1, "a"]);
      expect(JSONScalar.parseLiteral({
        kind: Kind.OBJECT,
        fields: [{name: {value: "a"}, value: literal(Kind.INT, "1")}]
      } as any)).toEqual({a: 1});
    });

    it("should return null for an unsupported literal", () => {
      expect(JSONScalar.parseLiteral({kind: Kind.ENUM, value: "X"} as any)).toBeNull();
    });
  });
});
