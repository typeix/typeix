import {getAllMetadataForTarget} from "@typeix/metadata";
import {<%= classify(name) %>} from "./<%= name %>";

describe("<%= classify(name) %>", () => {
  it("should record itself on the decorated method", () => {
    class Subject {
      @<%= classify(name) %>()
      action(): string {
        return "ok";
      }
    }

    const records = getAllMetadataForTarget(Subject);
    expect(records.some(record => record.metadataKey === <%= classify(name) %>.name)).toBe(true);
    expect(new Subject().action()).toBe("ok");
  });
});
