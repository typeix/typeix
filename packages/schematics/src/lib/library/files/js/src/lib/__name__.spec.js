import {<%= camelize(name) %>} from "./<%= name %>";

describe("<%= classify(name) %> library", () => {
  it("should expose its entry point", () => {
    expect(<%= camelize(name) %>()).toBe("<%= name %>");
  });
});
