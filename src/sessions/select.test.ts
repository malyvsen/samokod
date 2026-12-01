import { describe, expect, test } from "vitest";
import type { PlanEntry, ProgressView } from "../bindings";
import { FINISHED_PHASES } from "../components/plans/planDisplay";
import { testEntryWith, testStatus } from "../fixtures";
import {
	agentStatusOf,
	draftContextFor,
	followRename,
	isReadOnly,
	isSessionBusy,
	repairSelection,
	sideContentFor,
} from "./select";
import { emptyChat } from "./store";

describe("isReadOnly", () => {
	test("finished phases are read-only", () => {
		for (const phase of FINISHED_PHASES) {
			const entry = testEntryWith("done", phase, "Done", true, [
				testStatus("scoping"),
			]);
			expect(isReadOnly(entry)).toBe(true);
		}
	});

	test("active phases stay writable", () => {
		for (const phase of ["scoping", "executing"] as const) {
			const entry = testEntryWith("run", phase, "Run", true, [
				testStatus("scoping"),
			]);
			expect(isReadOnly(entry)).toBe(false);
		}
	});

	test("no selection is writable", () => {
		expect(isReadOnly(undefined)).toBe(false);
	});
});

describe("isSessionBusy", () => {
	test("working and approval are busy", () => {
		expect(isSessionBusy({ ...emptyChat(), working: true })).toBe(true);
		expect(isSessionBusy({ ...emptyChat(), approval: true })).toBe(true);
	});

	test("replaying is busy but preparing is not", () => {
		expect(
			isSessionBusy({ ...emptyChat(), start: { kind: "replaying" } }),
		).toBe(true);
		expect(
			isSessionBusy({ ...emptyChat(), start: { kind: "preparing" } }),
		).toBe(false);
		expect(isSessionBusy(emptyChat())).toBe(false);
	});
});

describe("agentStatusOf", () => {
	test("null and start phases map to idle", () => {
		expect(agentStatusOf(null)).toBe("idle");
		for (const start of [
			{ kind: "idle" },
			{ kind: "preparing" },
			{ kind: "replaying" },
			{
				kind: "failed",
				error: { raw: "boom", hint: "hint", retryable: true },
			},
		] as const) {
			expect(agentStatusOf({ ...emptyChat(), start })).toBe("idle");
		}
	});

	test("live turn states still surface", () => {
		expect(agentStatusOf({ ...emptyChat(), approval: true })).toBe("approval");
		expect(agentStatusOf({ ...emptyChat(), working: true })).toBe("working");
		expect(agentStatusOf({ ...emptyChat(), failed: true })).toBe("failed");
	});
});

describe("repairSelection", () => {
	test("keeps the current key when its plan still exists", () => {
		const plans = [
			testEntryWith("aaa", "scoping", "Alpha", true, [testStatus("scoping")]),
			testEntryWith("bbb", "scoping", "Beta", true, [testStatus("scoping")]),
		];
		const current = { plan: "aaa", role: "scoping" } as const;
		expect(repairSelection(plans, current, plans)).toBe(current);
	});

	test("advances the role when the entry no longer lists it", () => {
		const prev = [
			testEntryWith("aaa", "scoping", "Alpha", true, [testStatus("scoping")]),
		];
		const plans = [
			testEntryWith("aaa", "executing", "Alpha", true, [
				testStatus("executing"),
			]),
		];
		expect(
			repairSelection(plans, { plan: "aaa", role: "scoping" }, prev),
		).toEqual({
			plan: "aaa",
			role: "executing",
		});
	});

	test("falls back to most-recent when the viewed plan vanished", () => {
		const prev = [
			testEntryWith("aaa", "scoping", "Alpha", true, [testStatus("scoping")]),
			testEntryWith("bbb", "scoping", "Beta", true, [testStatus("scoping")]),
		];
		const plans = [
			testEntryWith("bbb", "scoping", "Beta", true, [testStatus("scoping")]),
		];
		expect(
			repairSelection(plans, { plan: "aaa", role: "scoping" }, prev),
		).toEqual({
			plan: "bbb",
			role: "scoping",
		});
	});

	test("advances the head on a same-name phase move", () => {
		const prev = [
			testEntryWith("aaa", "scoping", "Alpha", true, [testStatus("scoping")]),
		];
		const next = [
			testEntryWith("aaa", "executing", "Alpha", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]),
		];
		expect(
			repairSelection(next, { plan: "aaa", role: "scoping" }, prev),
		).toEqual({ plan: "aaa", role: "executing" });
	});

	test("advances executing to rebasing when the rebasing row started", () => {
		const prev = [
			testEntryWith("aaa", "executing", "Alpha", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]),
		];
		const next = [
			testEntryWith("aaa", "rebasing", "Alpha", true, [
				testStatus("scoping"),
				testStatus("executing"),
				testStatus("rebasing"),
			]),
		];
		expect(
			repairSelection(next, { plan: "aaa", role: "executing" }, prev),
		).toEqual({ plan: "aaa", role: "rebasing" });
	});

	test("follows a rename when the viewer was on the head", () => {
		const prev = [
			testEntryWith("aaa", "scoping", "Alpha", true, [testStatus("scoping")]),
		];
		const next = [
			testEntryWith("zzz", "scoping", "Zed", true, [testStatus("scoping")]),
			testEntryWith("aaa.slug", "executing", "Alpha", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]),
		];
		expect(
			repairSelection(next, { plan: "aaa", role: "scoping" }, prev),
		).toEqual({ plan: "aaa.slug", role: "executing" });
	});

	test("history viewer stays on the same role", () => {
		const prev = [
			testEntryWith("aaa", "executing", "Alpha", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]),
		];
		const next = [
			testEntryWith("aaa", "rebasing", "Alpha", true, [
				testStatus("scoping"),
				testStatus("executing"),
				testStatus("rebasing"),
			]),
		];
		const current = { plan: "aaa", role: "scoping" } as const;
		expect(repairSelection(next, current, prev)).toBe(current);
	});

	test("terminal move with no new session stays put", () => {
		const prev = [
			testEntryWith("aaa", "executing", "Alpha", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]),
		];
		const next = [
			testEntryWith("aaa", "completed", "Alpha", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]),
		];
		const current = { plan: "aaa", role: "executing" } as const;
		expect(repairSelection(next, current, prev)).toBe(current);
	});

	test("unrelated plan push keeps the viewed session", () => {
		const prev = [
			testEntryWith("aaa", "scoping", "Alpha", true, [testStatus("scoping")]),
			testEntryWith("bbb", "scoping", "Beta", true, [testStatus("scoping")]),
		];
		const next = [
			testEntryWith("bbb", "executing", "Beta", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]),
			testEntryWith("aaa", "scoping", "Alpha", true, [testStatus("scoping")]),
		];
		const current = { plan: "aaa", role: "scoping" } as const;
		expect(repairSelection(next, current, prev)).toBe(current);
	});

	test("returns null only for an empty list", () => {
		expect(
			repairSelection([], { plan: "aaa", role: "scoping" }, []),
		).toBeNull();
		expect(repairSelection([], null, [])).toBeNull();
	});
});

function rebasingEntry(
	progress: ProgressView | null,
	working: boolean,
): PlanEntry {
	return testEntryWith(
		"a",
		"rebasing",
		"Alpha",
		true,
		[testStatus("scoping"), testStatus("rebasing", { working })],
		false,
		true,
		["abc plan work", "def more work"],
		progress,
	);
}

describe("sideContentFor", () => {
	test("rebasing role returns commits with progress and working", () => {
		const entry = rebasingEntry(
			{ done: 1, total: 2, eta_secs: null, elapsed_secs: null },
			true,
		);
		expect(sideContentFor(entry, { plan: "a", role: "rebasing" }, [])).toEqual({
			kind: "commits",
			commits: ["abc plan work", "def more work"],
			done: 1,
			total: 2,
			working: true,
		});
	});

	test("rebasing role falls back when progress is null", () => {
		const entry = rebasingEntry(null, false);
		expect(sideContentFor(entry, { plan: "a", role: "rebasing" }, [])).toEqual({
			kind: "commits",
			commits: ["abc plan work", "def more work"],
			done: 0,
			total: 2,
			working: false,
		});
	});

	test("rebasing done clamps to total", () => {
		const entry = rebasingEntry(
			{ done: 5, total: 2, eta_secs: null, elapsed_secs: null },
			true,
		);
		expect(sideContentFor(entry, { plan: "a", role: "rebasing" }, [])).toEqual({
			kind: "commits",
			commits: ["abc plan work", "def more work"],
			done: 2,
			total: 2,
			working: true,
		});
	});

	test("other roles return todos", () => {
		const entry = testEntryWith(
			"a",
			"rebasing",
			"Alpha",
			true,
			[testStatus("scoping"), testStatus("executing")],
			false,
			true,
			["abc plan work"],
		);
		const todos = [{ content: "Wire view", status: "pending" } as const];
		expect(
			sideContentFor(entry, { plan: "a", role: "executing" }, [...todos]),
		).toEqual({ kind: "todos", todos: [...todos] });
		const executing = testEntryWith("b", "executing", "Beta", true, [
			testStatus("scoping"),
		]);
		expect(
			sideContentFor(executing, { plan: "b", role: "executing" }, [...todos]),
		).toEqual({ kind: "todos", todos: [...todos] });
		expect(sideContentFor(undefined, null, [...todos])).toEqual({
			kind: "todos",
			todos: [...todos],
		});
	});
});

describe("draftContextFor", () => {
	test("live session returns its context", () => {
		const entry = testEntryWith("aaa", "scoping", "First", false, [
			testStatus("scoping", {
				live: true,
				spend: { cost: 1.24, ctx_pct: 38.4 },
			}),
		]);
		expect(draftContextFor(entry, { plan: "aaa", role: "scoping" })).toBe(38.4);
	});

	test("idle session returns null", () => {
		const entry = testEntryWith("aaa", "scoping", "First", false, [
			testStatus("scoping", {
				live: false,
				spend: { cost: 1.24, ctx_pct: 38.4 },
			}),
		]);
		expect(draftContextFor(entry, { plan: "aaa", role: "scoping" })).toBeNull();
	});

	test("missing selection returns null", () => {
		const entry = testEntryWith("aaa", "scoping", "First", false, [
			testStatus("scoping", {
				live: true,
				spend: { cost: 1.24, ctx_pct: 38.4 },
			}),
		]);
		expect(draftContextFor(entry, null)).toBeNull();
		expect(draftContextFor(undefined, null)).toBeNull();
	});
});

describe("followRename", () => {
	test("honors selected when it derives from the acted plan", () => {
		const plans = [
			testEntryWith("aaa.slug", "executing", "Alpha", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]),
		];
		expect(
			followRename(plans, "aaa", { plan: "aaa.slug", role: "executing" }),
		).toEqual({ plan: "aaa.slug", role: "executing" });
	});

	test("resolves the renamed entry otherwise", () => {
		const plans = [
			testEntryWith("aaa", "scoping", "Alpha", true, [testStatus("scoping")]),
			testEntryWith("bbb.slug", "executing", "Beta", true, [
				testStatus("scoping"),
				testStatus("executing"),
			]),
		];
		expect(
			followRename(plans, "bbb", { plan: "bbb.slug", role: "executing" }),
		).toEqual({ plan: "bbb.slug", role: "executing" });
	});

	test("falls back to most-recent when no rename matches", () => {
		const plans = [
			testEntryWith("ccc", "scoping", "Gamma", true, [testStatus("scoping")]),
		];
		expect(
			followRename(plans, "bbb", { plan: "zzz", role: "scoping" }),
		).toEqual({
			plan: "ccc",
			role: "scoping",
		});
	});
});
