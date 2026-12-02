import { describe, expect, test } from "vitest";
import { shortPath } from "./paths";

describe("shortPath", () => {
	test("shortens paths under home to tilde", () => {
		expect(shortPath("/Users/x/Code/samokod", "/Users/x")).toBe(
			"~/Code/samokod",
		);
		expect(shortPath("/Users/x", "/Users/x")).toBe("~");
		expect(shortPath("/Users/x/Code", "/Users/x/")).toBe("~/Code");
		expect(shortPath("/Users/x", "/Users/x/")).toBe("~");
	});

	test("leaves outside paths unchanged", () => {
		expect(shortPath("/tmp/other", "/Users/x")).toBe("/tmp/other");
		expect(shortPath("/Users/y/Code", "/Users/x")).toBe("/Users/y/Code");
		expect(shortPath("/", "/Users/x")).toBe("/");
	});

	test("leaves paths unchanged without a usable home", () => {
		expect(shortPath("/Users/x/Code", null)).toBe("/Users/x/Code");
		expect(shortPath("/Users/x/Code", "")).toBe("/Users/x/Code");
		expect(shortPath("/", "/")).toBe("/");
	});
});
