import { describe, expect, test } from "vitest";
import { shortPath } from "./paths";

describe("shortPath", () => {
	test("shortens paths under home", () => {
		expect(shortPath("/Users/x/Code/samokod", "/Users/x")).toBe(
			"~/Code/samokod",
		);
	});

	test("maps exact home to tilde", () => {
		expect(shortPath("/Users/x", "/Users/x")).toBe("~");
	});

	test("leaves non-home paths unchanged", () => {
		expect(shortPath("/tmp/other", "/Users/x")).toBe("/tmp/other");
		expect(shortPath("/Users/y/Code", "/Users/x")).toBe("/Users/y/Code");
	});

	test("leaves root path unchanged", () => {
		expect(shortPath("/", "/Users/x")).toBe("/");
	});

	test("leaves paths unchanged without home", () => {
		expect(shortPath("/Users/x/Code", null)).toBe("/Users/x/Code");
		expect(shortPath("/Users/x/Code", "")).toBe("/Users/x/Code");
	});

	test("tolerates trailing-slash home", () => {
		expect(shortPath("/Users/x/Code", "/Users/x/")).toBe("~/Code");
		expect(shortPath("/Users/x", "/Users/x/")).toBe("~");
	});
});
