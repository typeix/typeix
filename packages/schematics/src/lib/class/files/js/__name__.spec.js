import {<%= classify(name) %>} from "./<%= name %>";

describe("<%= classify(name) %>", () => {
  it("should be constructible", () => {
    expect(new <%= classify(name) %>()).toBeInstanceOf(<%= classify(name) %>);
  });
});
