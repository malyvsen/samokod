import { describe, expect, test } from "vitest";
import type { CompletionView } from "./bindings";
import { acceptToken, caretToken, topMatch } from "./components/ghost";

function entries(...names: string[]): CompletionView[] {
	return names.map((name) => ({ name, description: `${name} does things` }));
}

describe("caretToken", () => {
	test("leading slash opens a token", () => {
		expect(caretToken("/rev", 4)).toEqual({ query: "rev", slashAt: 0 });
		expect(caretToken("/", 1)).toEqual({ query: "", slashAt: 0 });
	});

	test("leading whitespace still counts as leading", () => {
		expect(caretToken("   /rev", 7)).toEqual({ query: "rev", slashAt: 3 });
	});

	test("mid-text slashes never complete", () => {
		expect(caretToken("fix /rev", 8)).toBeNull();
		expect(caretToken("a / b", 5)).toBeNull();
	});

	test("@ mentions never complete", () => {
		expect(caretToken("@plan-ui", 8)).toBeNull();
		expect(caretToken("see @plan", 9)).toBeNull();
	});

	test("caret position gates the query", () => {
		expect(caretToken("/rev", 3)).toEqual({ query: "re", slashAt: 0 });
		expect(caretToken("/rev", 0)).toBeNull();
		expect(caretToken("", 0)).toBeNull();
	});

	test("offsets clamp to the text", () => {
		expect(caretToken("/rev", 99)).toEqual({ query: "rev", slashAt: 0 });
		expect(caretToken("/rev", -4)).toBeNull();
	});
});

describe("topMatch", () => {
	test("first prefix match wins", () => {
		expect(
			topMatch({ query: "r", slashAt: 0 }, entries("compact", "review"))?.name,
		).toBe("review");
		expect(
			topMatch({ query: "", slashAt: 0 }, entries("compact", "review"))?.name,
		).toBe("compact");
	});

	test("exact full name leaves nothing to complete", () => {
		expect(
			topMatch({ query: "review", slashAt: 0 }, entries("review")),
		).toBeNull();
		expect(
			topMatch(
				{ query: "review", slashAt: 0 },
				entries("review", "review-board"),
			)?.name,
		).toBe("review-board");
	});

	test("no match and no token stay empty", () => {
		expect(
			topMatch({ query: "zzz", slashAt: 0 }, entries("review")),
		).toBeNull();
		expect(topMatch(null, entries("review"))).toBeNull();
		expect(topMatch({ query: "r", slashAt: 0 }, [])).toBeNull();
	});
});

describe("acceptToken", () => {
	test("token rewrites in place with trailing space", () => {
		expect(acceptToken("/rev", { query: "rev", slashAt: 0 }, "review")).toEqual(
			{
				text: "/review ",
				caret: 8,
			},
		);
	});

	test("rest of the line stays untouched and caret follows the insert", () => {
		expect(
			acceptToken("/rev and more", { query: "rev", slashAt: 0 }, "review"),
		).toEqual({ text: "/review and more", caret: 8 });
	});

	test("leading whitespace survives the rewrite", () => {
		expect(acceptToken("  /re", { query: "re", slashAt: 2 }, "review")).toEqual(
			{
				text: "  /review ",
				caret: 10,
			},
		);
	});
});
