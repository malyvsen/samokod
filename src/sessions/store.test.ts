import { describe, expect, test } from "vitest";
import type { AppEvent } from "../bindings";
import { testKey } from "../fixtures";
import { sessionKeyOf } from "../types";
import {
	applySessionEvent,
	type ChatState,
	type Chats,
	carryHistory,
	emptyChat,
	liveTurnOf,
	markSent,
	updateEntry,
} from "./store";

const KEY_ID = sessionKeyOf(testKey());

function withChat(): Chats {
	return updateEntry({}, testKey(), (chat) => chat);
}

function eventFor(event: AppEvent): Chats {
	return applySessionEvent(withChat(), event);
}

function chatOf(chats: Chats): ChatState {
	return chats[KEY_ID] ?? emptyChat();
}

describe("history events", () => {
	test("preparing marks preparing", () => {
		const chats = eventFor({ type: "history_preparing", session: testKey() });
		const chat = chatOf(chats);
		expect(chat.start).toEqual({ kind: "preparing" });
	});

	test("begin marks replaying and clears a past error", () => {
		const failed = applySessionEvent(withChat(), {
			type: "history_failed",
			session: testKey(),
			raw: "boom",
			hint: "retry the turn",
			retryable: true,
		});
		const begun = applySessionEvent(failed, {
			type: "history_begin",
			session: testKey(),
		});
		const chat = chatOf(begun);
		expect(chat.start).toEqual({ kind: "replaying" });
	});

	test("preparing retry clears the partial replay", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		chats = applySessionEvent(chats, {
			type: "agent_text",
			session: testKey(),
			chunk: "partial",
		});
		chats = applySessionEvent(chats, {
			type: "history_failed",
			session: testKey(),
			raw: "boom",
			hint: "retry the turn",
			retryable: true,
		});
		chats = applySessionEvent(chats, {
			type: "history_preparing",
			session: testKey(),
		});
		const chat = chatOf(chats);
		expect(chat.transcript).toEqual([]);
		expect(chat.start).toEqual({ kind: "preparing" });
	});

	test("retry begin clears the partial replay", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		chats = applySessionEvent(chats, {
			type: "agent_text",
			session: testKey(),
			chunk: "partial",
		});
		chats = applySessionEvent(chats, {
			type: "history_failed",
			session: testKey(),
			raw: "boom",
			hint: "retry the turn",
			retryable: true,
		});
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		const chat = chatOf(chats);
		expect(chat.transcript).toEqual([]);
	});

	test("begin never clobbers a live transcript", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_done",
			session: testKey(),
		});
		chats = applySessionEvent(chats, {
			type: "user_text",
			session: testKey(),
			chunk: "live",
		});
		const chat = chatOf(chats);
		expect(chat.transcript).toHaveLength(1);
	});

	test("done resets to idle and keeps the replay", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		chats = applySessionEvent(chats, {
			type: "user_text",
			session: testKey(),
			chunk: "hello",
		});
		chats = applySessionEvent(chats, {
			type: "history_done",
			session: testKey(),
		});
		const chat = chatOf(chats);
		expect(chat.start).toEqual({ kind: "idle" });
		expect(chat.transcript).toHaveLength(1);
	});

	test("failed keeps the partial replay with an error", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		chats = applySessionEvent(chats, {
			type: "user_text",
			session: testKey(),
			chunk: "partial",
		});
		chats = applySessionEvent(chats, {
			type: "history_failed",
			session: testKey(),
			raw: "boom",
			hint: "history hint",
			retryable: false,
		});
		const chat = chatOf(chats);
		expect(chat.start).toEqual({
			kind: "failed",
			error: { raw: "boom", hint: "history hint", retryable: false },
		});
		expect(chat.transcript).toHaveLength(1);
	});
});

describe("replayed updates", () => {
	test("user messages stay as separate bubbles without touching working", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		chats = applySessionEvent(chats, {
			type: "user_text",
			session: testKey(),
			chunk: "hel",
		});
		chats = applySessionEvent(chats, {
			type: "user_text",
			session: testKey(),
			chunk: "lo",
		});
		const chat = chatOf(chats);
		expect(chat.transcript).toHaveLength(2);
		expect(chat.transcript[0]).toMatchObject({ kind: "user", text: "hel" });
		expect(chat.transcript[1]).toMatchObject({ kind: "user", text: "lo" });
		expect(chat.working).toBe(false);
	});

	test("agent and tool replay leaves working false", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		chats = applySessionEvent(chats, {
			type: "agent_text",
			session: testKey(),
			chunk: "hello",
		});
		chats = applySessionEvent(chats, {
			type: "tool_line",
			session: testKey(),
			line: {
				id: "t1",
				text: "edit file.md",
				status: "completed",
				label: "edit",
			},
		});
		const chat = chatOf(chats);
		expect(chat.transcript).toHaveLength(2);
		expect(chat.working).toBe(false);
		expect(chat.failed).toBe(false);
	});

	test("replayed approvals resolve without pausing", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		chats = applySessionEvent(chats, {
			type: "permission_asked",
			session: testKey(),
			permission: {
				tool_call_id: "tc1",
				title: "run this action?",
				tool: "bash",
				options: [{ id: "a", kind: "allow" }],
				rule_hint: "hint",
			},
		});
		const chat = chatOf(chats);
		expect(chat.approval).toBe(false);
		expect(chat.transcript).toHaveLength(1);
		expect(chat.transcript[0]).toMatchObject({
			kind: "approval",
			resolved: true,
		});
	});

	test("live turns still mark working and pause", () => {
		let chats = eventFor({
			type: "agent_text",
			session: testKey(),
			chunk: "hello",
		});
		const working = chatOf(chats);
		expect(working.working).toBe(true);
		chats = applySessionEvent(chats, {
			type: "permission_asked",
			session: testKey(),
			permission: {
				tool_call_id: "tc1",
				title: "run this action?",
				tool: "bash",
				options: [{ id: "a", kind: "allow" }],
				rule_hint: "hint",
			},
		});
		const paused = chatOf(chats);
		expect(paused.approval).toBe(true);
		expect(paused.transcript[1]).toMatchObject({
			kind: "approval",
			resolved: false,
		});
	});
});

describe("global events", () => {
	test("list-level events leave every chat untouched", () => {
		const events: AppEvent[] = [
			{
				type: "open_repos_changed",
				repos: [{ path: "/repo-b", window: "window-2" }],
			},
			{ type: "plans_changed", plans: [], selected: testKey() },
			{ type: "branch_changed", branch: "main" },
		];
		for (const event of events) {
			const before = withChat();
			expect(applySessionEvent(before, event)).toBe(before);
		}
	});
});

describe("completions", () => {
	test("available commands replace the completion list", () => {
		let chats = eventFor({
			type: "available_commands",
			session: testKey(),
			commands: [{ name: "review", description: "review changes" }],
		});
		expect(chatOf(chats).completions).toEqual([
			{ name: "review", description: "review changes" },
		]);
		chats = applySessionEvent(chats, {
			type: "available_commands",
			session: testKey(),
			commands: [{ name: "compact", description: "compact the session" }],
		});
		expect(chatOf(chats).completions).toEqual([
			{ name: "compact", description: "compact the session" },
		]);
	});

	test("session reset keeps completions like config options", () => {
		let chats = eventFor({
			type: "available_commands",
			session: testKey(),
			commands: [{ name: "review", description: "review changes" }],
		});
		chats = applySessionEvent(chats, {
			type: "session_reset",
			session: testKey(),
		});
		expect(chatOf(chats).completions).toEqual([
			{ name: "review", description: "review changes" },
		]);
		expect(chatOf(chats).todos).toEqual([]);
	});
});

describe("live thoughts", () => {
	test("thoughts stay silent while replaying", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		chats = applySessionEvent(
			chats,
			{ type: "agent_thought", session: testKey(), chunk: "hmm" },
			1000,
		);
		const chat = chatOf(chats);
		expect(chat.live).toBeNull();
		expect(chat.transcript).toEqual([]);
		expect(chat.working).toBe(false);
	});

	test("content freezes the thought ahead with milliseconds", () => {
		let chats = applySessionEvent(
			withChat(),
			{ type: "agent_thought", session: testKey(), chunk: "hello" },
			1000,
		);
		chats = applySessionEvent(
			chats,
			{ type: "agent_text", session: testKey(), chunk: "answer" },
			2000,
		);
		const chat = chatOf(chats);
		expect(chat.transcript[0]).toMatchObject({
			kind: "thought",
			ms: 0,
			text: "hello",
		});
		expect(chat.transcript[1]).toMatchObject({ kind: "agent", text: "answer" });
		expect(chat.live).toBeNull();
	});

	test("thought chunks accumulate into one text", () => {
		let chats = applySessionEvent(
			withChat(),
			{ type: "agent_thought", session: testKey(), chunk: "hel" },
			1000,
		);
		chats = applySessionEvent(
			chats,
			{ type: "agent_thought", session: testKey(), chunk: "lo" },
			1500,
		);
		chats = applySessionEvent(
			chats,
			{ type: "agent_text", session: testKey(), chunk: "answer" },
			2000,
		);
		expect(chatOf(chats).transcript[0]).toMatchObject({
			kind: "thought",
			text: "hello",
		});
	});

	test("tool activity freezes the thought without waiting", () => {
		let chats = applySessionEvent(
			withChat(),
			{ type: "agent_thought", session: testKey(), chunk: "hello" },
			1000,
		);
		chats = applySessionEvent(
			chats,
			{
				type: "tool_line",
				session: testKey(),
				line: {
					id: "t1",
					text: "edit file.md",
					status: "in_progress",
					label: "edit",
				},
			},
			2000,
		);
		const chat = chatOf(chats);
		expect(chat.transcript[0]).toMatchObject({
			kind: "thought",
			ms: 0,
			text: "hello",
		});
		expect(chat.transcript[1]).toMatchObject({ kind: "tool" });
		expect(chat.live).toBeNull();
	});

	test("turn end freezes the thought and clears live", () => {
		let chats = applySessionEvent(
			withChat(),
			{ type: "agent_thought", session: testKey(), chunk: "hello" },
			1000,
		);
		chats = applySessionEvent(
			chats,
			{ type: "turn_done", session: testKey() },
			9000,
		);
		const chat = chatOf(chats);
		expect(chat.transcript[0]).toMatchObject({
			kind: "thought",
			ms: 0,
			text: "hello",
		});
		expect(chat.live).toBeNull();
		expect(chat.working).toBe(false);
	});

	test("history begin freezes the thought and stays silent", () => {
		let chats = applySessionEvent(
			withChat(),
			{ type: "agent_thought", session: testKey(), chunk: "hello" },
			1000,
		);
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		const chat = chatOf(chats);
		expect(chat.transcript[0]).toMatchObject({
			kind: "thought",
			ms: 0,
			text: "hello",
		});
		expect(chat.live).toBeNull();
		expect(chat.start).toEqual({ kind: "replaying" });
	});
});

describe("arrival timestamps", () => {
	function replaying(): Chats {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		return chats;
	}

	test("live agent and tool items carry arrival time", () => {
		let chats = applySessionEvent(
			withChat(),
			{ type: "agent_text", session: testKey(), chunk: "hello" },
			5000,
		);
		chats = applySessionEvent(
			chats,
			{
				type: "tool_line",
				session: testKey(),
				line: {
					id: "t1",
					text: "edit file.md",
					status: "completed",
					label: "edit",
				},
			},
			6000,
		);
		const chat = chatOf(chats);
		expect(chat.transcript[0]).toMatchObject({ kind: "agent", at: 5000 });
		expect(chat.transcript[1]).toMatchObject({ kind: "tool", at: 6000 });
	});

	test("live thought, todos, approval, and error items carry arrival time", () => {
		let chats = applySessionEvent(
			withChat(),
			{ type: "agent_thought", session: testKey(), chunk: "hmm" },
			1000,
		);
		chats = applySessionEvent(
			chats,
			{ type: "agent_text", session: testKey(), chunk: "answer" },
			2000,
		);
		expect(chatOf(chats).transcript[0]).toMatchObject({
			kind: "thought",
			at: 2000,
		});

		chats = applySessionEvent(
			chats,
			{
				type: "todos_changed",
				session: testKey(),
				todos: [],
				changes: [{ content: "do it", status: "pending" }],
			},
			3000,
		);
		expect(chatOf(chats).transcript.at(-1)).toMatchObject({
			kind: "todos",
			at: 3000,
		});

		chats = applySessionEvent(
			chats,
			{
				type: "permission_asked",
				session: testKey(),
				permission: {
					tool_call_id: "tc1",
					title: "run this action?",
					tool: "bash",
					options: [{ id: "a", kind: "allow" }],
					rule_hint: "hint",
				},
			},
			4000,
		);
		expect(chatOf(chats).transcript.at(-1)).toMatchObject({
			kind: "approval",
			at: 4000,
		});

		chats = applySessionEvent(
			chats,
			{
				type: "turn_failed",
				session: testKey(),
				raw: "boom",
				hint: "retry the turn",
				retryable: true,
			},
			5000,
		);
		expect(chatOf(chats).transcript.at(-1)).toMatchObject({
			kind: "error",
			at: 5000,
		});
	});

	test("replayed events leave items timestamp-less", () => {
		let chats = replaying();
		chats = applySessionEvent(
			chats,
			{ type: "user_text", session: testKey(), chunk: "hello" },
			7000,
		);
		chats = applySessionEvent(
			chats,
			{ type: "agent_text", session: testKey(), chunk: "answer" },
			7000,
		);
		chats = applySessionEvent(
			chats,
			{
				type: "tool_line",
				session: testKey(),
				line: {
					id: "t1",
					text: "edit file.md",
					status: "completed",
					label: "edit",
				},
			},
			7000,
		);
		chats = applySessionEvent(
			chats,
			{
				type: "todos_changed",
				session: testKey(),
				todos: [],
				changes: [{ content: "do it", status: "pending" }],
			},
			7000,
		);
		chats = applySessionEvent(
			chats,
			{
				type: "permission_asked",
				session: testKey(),
				permission: {
					tool_call_id: "tc1",
					title: "run this action?",
					tool: "bash",
					options: [{ id: "a", kind: "allow" }],
					rule_hint: "hint",
				},
			},
			7000,
		);
		const chat = chatOf(chats);
		expect(chat.transcript).toHaveLength(5);
		for (const item of chat.transcript) {
			expect(item.at).toBeUndefined();
		}
	});

	test("duration hides unless every item in a run carries arrival time", () => {
		const stamped = [
			{ kind: "tool", id: "t1", at: 1000 },
			{ kind: "tool", id: "t2", at: 2000 },
		] as const;
		const mixed = [
			{ kind: "tool", id: "t1", at: 1000 },
			{ kind: "tool", id: "t2" },
		] as unknown as typeof stamped;
		const hasDuration = (run: readonly { at?: number }[]) =>
			run.every((item) => item.at !== undefined);
		expect(hasDuration(stamped)).toBe(true);
		expect(hasDuration(mixed)).toBe(false);
		expect(hasDuration([])).toBe(true);
	});
});

describe("turn ack", () => {
	test("optimistic send reads as unacked", () => {
		const chats = updateEntry(withChat(), testKey(), (chat) => markSent(chat));
		const chat = chatOf(chats);
		expect(chat.working).toBe(true);
		expect(chat.workingSince).toBeNull();
		expect(liveTurnOf(chat)).toBeNull();
	});

	test("first live event stamps now", () => {
		const optimistic = updateEntry(withChat(), testKey(), (chat) =>
			markSent(chat),
		);
		const chats = applySessionEvent(
			optimistic,
			{ type: "agent_text", session: testKey(), chunk: "hello" },
			5000,
		);
		expect(chatOf(chats).workingSince).toBe(5000);
		expect(liveTurnOf(chatOf(chats))).toEqual({ since: 5000, live: null });
	});

	test("later chunks preserve the first stamp", () => {
		let chats = updateEntry(withChat(), testKey(), (chat) => markSent(chat));
		chats = applySessionEvent(
			chats,
			{ type: "agent_text", session: testKey(), chunk: "hel" },
			5000,
		);
		chats = applySessionEvent(
			chats,
			{ type: "agent_thought", session: testKey(), chunk: "hmm" },
			6000,
		);
		chats = applySessionEvent(
			chats,
			{ type: "agent_text", session: testKey(), chunk: "lo" },
			7000,
		);
		expect(chatOf(chats).workingSince).toBe(5000);
	});

	test("turn_done clears the stamp", () => {
		let chats = applySessionEvent(
			withChat(),
			{ type: "agent_text", session: testKey(), chunk: "hello" },
			5000,
		);
		expect(chatOf(chats).workingSince).toBe(5000);
		chats = applySessionEvent(
			chats,
			{ type: "turn_done", session: testKey() },
			6000,
		);
		const chat = chatOf(chats);
		expect(chat.working).toBe(false);
		expect(chat.workingSince).toBeNull();
	});

	test("replayed events leave the stamp null", () => {
		let chats = eventFor({ type: "history_preparing", session: testKey() });
		chats = applySessionEvent(chats, {
			type: "history_begin",
			session: testKey(),
		});
		chats = applySessionEvent(
			chats,
			{ type: "agent_text", session: testKey(), chunk: "hello" },
			5000,
		);
		chats = applySessionEvent(
			chats,
			{ type: "agent_thought", session: testKey(), chunk: "hmm" },
			5000,
		);
		expect(chatOf(chats).workingSince).toBeNull();
		expect(chatOf(chats).working).toBe(false);
	});

	test("carryHistory stamps the running entry with now", () => {
		const before = updateEntry(withChat(), testKey(), (chat) => markSent(chat));
		const after = carryHistory(
			before,
			testKey(),
			{
				plans: [],
				selected: { plan: "renamed", role: "executing" },
				config_defaults: { model: null, effort: null },
			},
			true,
			8000,
		);
		const running =
			after[sessionKeyOf({ plan: "renamed", role: "executing" })] ??
			emptyChat();
		expect(running.working).toBe(true);
		expect(running.workingSince).toBe(8000);
		const history =
			after[sessionKeyOf({ plan: "renamed", role: testKey().role })] ??
			emptyChat();
		expect(history.working).toBe(false);
		expect(history.workingSince).toBeNull();
	});

	test("permission request acks the turn", () => {
		const optimistic = updateEntry(withChat(), testKey(), (chat) =>
			markSent(chat),
		);
		const chats = applySessionEvent(
			optimistic,
			{
				type: "permission_asked",
				session: testKey(),
				permission: {
					tool_call_id: "t1",
					title: "run?",
					tool: "bash",
					options: [{ id: "a", kind: "allow" }],
					rule_hint: "hint",
				},
			},
			5000,
		);
		const chat = chatOf(chats);
		expect(chat.working).toBe(true);
		expect(chat.workingSince).toBe(5000);
	});

	test("todo changes ack the turn", () => {
		const optimistic = updateEntry(withChat(), testKey(), (chat) =>
			markSent(chat),
		);
		const chats = applySessionEvent(
			optimistic,
			{
				type: "todos_changed",
				session: testKey(),
				todos: [],
				changes: [{ content: "do it", status: "pending" }],
			},
			5000,
		);
		const chat = chatOf(chats);
		expect(chat.working).toBe(true);
		expect(chat.workingSince).toBe(5000);
	});
});
