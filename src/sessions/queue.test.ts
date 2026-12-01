import { renderHook } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { testKey } from "../fixtures";
import {
	moveQueuedItem,
	prependQueuedItem,
	queueReducer,
	resolveDrain,
	useSessionQueues,
} from "./queue";

describe("queueReducer", () => {
	test("enqueue appends per session", () => {
		const next = queueReducer(
			{},
			{
				type: "enqueue",
				sessionId: "a",
				message: { id: "1", text: "hello" },
			},
		);
		expect(next.a?.items).toEqual([{ id: "1", text: "hello" }]);
		expect(next.a?.editingId).toBeNull();
	});

	test("remove drops the item", () => {
		const start = {
			a: { items: [{ id: "1", text: "hello" }], editingId: null },
		};
		const next = queueReducer(start, {
			type: "remove",
			sessionId: "a",
			id: "1",
		});
		expect(next.a).toBeUndefined();
	});

	test("setText rewrites the item", () => {
		const start = {
			a: { items: [{ id: "1", text: "hello" }], editingId: null },
		};
		const next = queueReducer(start, {
			type: "setText",
			sessionId: "a",
			id: "1",
			text: "world",
		});
		expect(next.a?.items).toEqual([{ id: "1", text: "world" }]);
	});

	test("setEditing tracks the edited item", () => {
		const start = {
			a: { items: [{ id: "1", text: "hello" }], editingId: null },
		};
		const next = queueReducer(start, {
			type: "setEditing",
			sessionId: "a",
			id: "1",
		});
		expect(next.a?.editingId).toBe("1");
	});

	test("unknown session yields empty items", () => {
		const { result } = renderHook(() => useSessionQueues(testKey()));
		expect(result.current.items).toEqual([]);
		expect(result.current.editingId).toBeNull();
	});

	test("move middle up swaps with predecessor", () => {
		const start = {
			a: {
				items: [
					{ id: "1", text: "first" },
					{ id: "2", text: "second" },
					{ id: "3", text: "third" },
				],
				editingId: null,
			},
		};
		const next = queueReducer(start, {
			type: "move",
			sessionId: "a",
			id: "2",
			direction: "up",
		});
		expect(next.a?.items.map((item) => item.id)).toEqual(["2", "1", "3"]);
	});

	test("move preserves editingId", () => {
		const start = {
			a: {
				items: [
					{ id: "1", text: "first" },
					{ id: "2", text: "second" },
				],
				editingId: "2",
			},
		};
		const next = queueReducer(start, {
			type: "move",
			sessionId: "a",
			id: "2",
			direction: "up",
		});
		expect(next.a?.items.map((item) => item.id)).toEqual(["2", "1"]);
		expect(next.a?.editingId).toBe("2");
	});

	test("move only touches the targeted session", () => {
		const start = {
			a: {
				items: [
					{ id: "1", text: "first" },
					{ id: "2", text: "second" },
				],
				editingId: null,
			},
			b: { items: [{ id: "9", text: "other" }], editingId: null },
		};
		const next = queueReducer(start, {
			type: "move",
			sessionId: "a",
			id: "2",
			direction: "up",
		});
		expect(next.a?.items.map((item) => item.id)).toEqual(["2", "1"]);
		expect(next.b).toBe(start.b);
	});

	test("move no-op returns the same state reference", () => {
		const start = {
			a: {
				items: [
					{ id: "1", text: "first" },
					{ id: "2", text: "second" },
				],
				editingId: null,
			},
		};
		expect(
			queueReducer(start, {
				type: "move",
				sessionId: "a",
				id: "1",
				direction: "up",
			}),
		).toBe(start);
		expect(
			queueReducer(start, {
				type: "move",
				sessionId: "a",
				id: "unknown",
				direction: "up",
			}),
		).toBe(start);
	});

	test("prepend restores the head to front", () => {
		const start = {
			a: { items: [{ id: "2", text: "second" }], editingId: null },
		};
		const next = queueReducer(start, {
			type: "prepend",
			sessionId: "a",
			message: { id: "1", text: "first" },
		});
		expect(next.a?.items).toEqual([
			{ id: "1", text: "first" },
			{ id: "2", text: "second" },
		]);
	});
});

describe("prependQueuedItem", () => {
	test("prepends to front", () => {
		expect(
			prependQueuedItem([{ id: "2", text: "second" }], {
				id: "1",
				text: "first",
			}),
		).toEqual([
			{ id: "1", text: "first" },
			{ id: "2", text: "second" },
		]);
	});
});

describe("moveQueuedItem", () => {
	const items = [
		{ id: "1", text: "first" },
		{ id: "2", text: "second" },
		{ id: "3", text: "third" },
	];
	test("middle up swaps with predecessor", () => {
		expect(moveQueuedItem(items, "2", "up")?.map((item) => item.id)).toEqual([
			"2",
			"1",
			"3",
		]);
	});
	test("middle down swaps with successor", () => {
		expect(moveQueuedItem(items, "2", "down")?.map((item) => item.id)).toEqual([
			"1",
			"3",
			"2",
		]);
	});
	test("first up returns null", () => {
		expect(moveQueuedItem(items, "1", "up")).toBeNull();
	});
	test("last down returns null", () => {
		expect(moveQueuedItem(items, "3", "down")).toBeNull();
	});
	test("unknown id returns null", () => {
		expect(moveQueuedItem(items, "unknown", "up")).toBeNull();
	});
});

describe("resolveDrain", () => {
	const head = { id: "1", text: "first" };
	const second = { id: "2", text: "second" };
	test("idle with head and no edit drains", () => {
		expect(resolveDrain([head], null, "idle")).toEqual({ kind: "drain", head });
	});
	test("idle empty never drains", () => {
		expect(resolveDrain([], null, "idle")).toEqual({
			kind: "blocked",
			reason: "empty-queue",
		});
	});
	test("non-idle never drains", () => {
		expect(resolveDrain([head], null, "working")).toEqual({
			kind: "blocked",
			reason: "non-idle",
		});
		expect(resolveDrain([head], null, "approval")).toEqual({
			kind: "blocked",
			reason: "non-idle",
		});
		expect(resolveDrain([head], null, "failed")).toEqual({
			kind: "blocked",
			reason: "non-idle",
		});
	});
	test("editing head holds the drain", () => {
		expect(resolveDrain([head, second], "1", "idle")).toEqual({
			kind: "blocked",
			reason: "editing-head",
		});
	});
	test("editing non-head still drains", () => {
		expect(resolveDrain([head, second], "2", "idle")).toEqual({
			kind: "drain",
			head,
		});
	});
});
